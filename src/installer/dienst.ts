/**
 * Der Installer als Dienst (COPI-261): wartet auf die Sperre, sperrt liegen gebliebene Modulrollen und arbeitet dann Schritt für
 * Schritt (`lauf.ts`).
 *
 * Die Sperre ist `LOCK TABLE cockpit.installer_sperre IN EXCLUSIVE MODE` in einer offenen Transaktion auf einer eigenen Verbindung mit
 * dem Zugang des Cockpits: sperren kann die Tabelle nur, wer Rechte an ihr hat, also keine Rolle eines Moduls. `pg_dump` (ACCESS SHARE)
 * verträgt sich damit. Eine Amtszeit reicht vom Erlangen der Sperre bis zu ihrem Verlust. Alle anderen
 * Verbindungen gehören zur Amtszeit und werden mit ihr gekappt: ein Schritt, der dann noch läuft, bekommt keine Anweisung mehr zur
 * Datenbank, sein Antrag bleibt in Arbeit und wird in der nächsten Amtszeit fortgesetzt. Eine Anweisung, die auf dem Server schon
 * läuft, endet damit nicht; die Sitzung einer Modulrolle beendet erst `modulRollenSperren` zu Beginn der nächsten Amtszeit.
 *
 * Passen Datenbank oder Cockpit nicht mehr zu seinem Image (`hindernisLesen`), nimmt er keine Arbeit an und meldet sich nicht,
 * auch nicht vor der ersten Prüfung. Nur die Lizenzdatei liest er trotzdem (`lizenz.ts`).
 */
import { setTimeout as warten } from 'node:timers/promises';
import pg from 'pg';
import { migrationsstand, zeitgrenzenAbschalten } from '../datenbank/migrationen.js';
import { instanzLesen } from '../status/instanz-speicher.js';
import { anzeigeVersion } from '../status/instanz.js';
import { STANDARD_GRENZEN, type Grenzen, type Zugaenge } from './einspielen.js';
import type { PrivaterZugang } from './forgejo.js';
import { kurzText } from './kurztext.js';
import { installerMelden } from './installer-speicher.js';
import { laufSchritt, type LaufAbhaengigkeiten, type Log } from './lauf.js';
import { lizenzSchritt } from './lizenz.js';
import { modulRollenSperren, verbindenAlsErstellen } from './rollen.js';

const TAKT_MS = 5000;
/** Das Cockpit hält den Installer nach zwei Minuten ohne Meldung für weg. */
const MELDE_MS = 20_000;
/** So lange darf der laufende Schritt nach dem Stoppsignal noch brauchen; die Compose-Datei lässt dafür 60 Sekunden. */
const STOPP_MS = 30_000;
const VERBINDEN_MS = 10_000;
const NAME = 'cockpit-installer';
const SPERRE_TABELLE = 'cockpit.installer_sperre';
/** `lock_not_available`: ein anderer hat die Sperre. */
const BELEGT = '55P03';

export interface DienstOptionen {
  /** Der Zugang der Installer-Rolle (`COCKPIT_INSTALLER_URL`). */
  readonly installerUrl: string;
  /** Der Zugang des Cockpits (`DATABASE_URL`). */
  readonly kernUrl: string;
  readonly leserRolle: string;
  readonly holen: typeof fetch;
  readonly log: Log;
  readonly version: string;
  readonly signal: AbortSignal;
  readonly taktMs?: number;
  readonly meldeMs?: number;
  readonly stoppMs?: number;
  readonly grenzen?: Grenzen;
  /** `COCKPIT_FREMDER_CODE`. */
  readonly fremderCode?: readonly string[];
  /** `COCKPIT_PRIVATE_QUELLE` und `COCKPIT_LIZENZSCHLUESSEL`. */
  readonly zugang?: PrivaterZugang | undefined;
  /** `COCKPIT_MODULVERZEICHNIS`; ohne Angabe nimmt der Installer keine Module mit Code an. */
  readonly modulverzeichnis?: string | undefined;
}

/** Arbeitet, bis `signal` abbricht. Verliert er die Datenbank, verbindet er sich neu. */
export async function installerDienst(o: DienstOptionen): Promise<void> {
  while (!o.signal.aborted) {
    try {
      await amtszeit(o);
    } catch (fehler) {
      o.log.error({ grund: grundAus(fehler) }, 'Installer: Störung, neuer Versuch folgt');
    }
    await pause(o.taktMs ?? TAKT_MS, o.signal);
  }
}

function grundAus(fehler: unknown): string {
  return kurzText(fehler instanceof Error ? fehler.message : 'unbekannt', 300);
}

/** Wartet, endet aber sofort mit dem Signal. */
async function pause(ms: number, signal: AbortSignal): Promise<void> {
  await warten(ms, undefined, { signal }).catch(() => undefined);
}

/**
 * Wartet auf den Schritt, aber nicht über den Verlust der Sperre hinaus und nach dem Stoppsignal höchstens `stoppMs`. Die
 * Empfänger gelten je Schritt: an einem Versprechen, das die ganze Amtszeit lebt, sammelte sich je Schritt eine Reaktion an.
 */
async function abwarten(schritt: Promise<void>, stopp: AbortSignal, verloren: AbortSignal, stoppMs: number): Promise<void> {
  const fertigMit = new AbortController();
  let frist: NodeJS.Timeout | undefined;
  const abgebrochen = new Promise<void>((fertig) => {
    const beginnen = (): void => {
      frist = setTimeout(fertig, stoppMs);
    };
    const bis = { once: true, signal: fertigMit.signal };
    verloren.addEventListener('abort', () => fertig(), bis);
    stopp.addEventListener('abort', beginnen, bis);
    if (stopp.aborted) {
      beginnen();
    }
    if (verloren.aborted) {
      fertig();
    }
  });
  try {
    await Promise.race([schritt, abgebrochen]);
  } finally {
    clearTimeout(frist);
    fertigMit.abort();
  }
}

async function amtszeit(o: DienstOptionen): Promise<void> {
  const verloren = new AbortController();
  const sperre = new pg.Client({
    connectionString: o.kernUrl,
    application_name: `${NAME}-sperre`,
    keepAlive: true,
    connectionTimeoutMillis: VERBINDEN_MS,
    query_timeout: VERBINDEN_MS,
  });
  sperre.on('error', () => verloren.abort());
  sperre.on('end', () => verloren.abort());
  await sperre.connect();
  try {
    await zeitgrenzenAbschalten(sperre);
    if (!(await sperreErlangen(o, sperre))) {
      return;
    }
    await arbeitenMitSperre(o, sperre, verloren);
  } finally {
    await sperre.end().catch(() => undefined);
  }
}

/**
 * Ein Versuch in eigener Transaktion, ohne zu warten; gelingt er, bleibt sie offen. READ COMMITTED: untätig hält sie dann weder
 * Snapshot noch Transaktionsnummer und damit VACUUM nicht auf.
 */
async function sperreVersuchen(sperre: pg.Client): Promise<boolean> {
  try {
    await sperre.query(`BEGIN ISOLATION LEVEL READ COMMITTED; LOCK TABLE ${SPERRE_TABELLE} IN EXCLUSIVE MODE NOWAIT`);
    return true;
  } catch (fehler) {
    if (!(fehler instanceof pg.DatabaseError && fehler.code === BELEGT)) {
      throw fehler;
    }
    await sperre.query('ROLLBACK');
    return false;
  }
}

/** Wartet, solange ein anderer die Sperre hat; `false` beim Stoppsignal. */
async function sperreErlangen(o: DienstOptionen, sperre: pg.Client): Promise<boolean> {
  let gemeldet = false;
  while (!o.signal.aborted) {
    if (await sperreVersuchen(sperre)) {
      return true;
    }
    if (!gemeldet) {
      gemeldet = true;
      o.log.info({ halter: await halterLesen(sperre) }, 'Installer wartet: ein anderer arbeitet');
    }
    await pause(o.taktMs ?? TAKT_MS, o.signal);
  }
  return false;
}

/** Die Rolle, die die Sperre hält; `unbekannt`, wenn sie inzwischen frei oder nicht zu lesen ist. */
async function halterLesen(sperre: pg.Client): Promise<string> {
  const ergebnis = await sperre.query<{ rolle: string | null }>(
    `SELECT a.usename AS rolle FROM pg_catalog.pg_locks l JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'relation' AND l.granted AND l.mode = 'ExclusiveLock' AND l.relation = $1::pg_catalog.regclass
        AND a.datname = pg_catalog.current_database() LIMIT 1`,
    [SPERRE_TABELLE],
  );
  return ergebnis.rows[0]?.rolle ?? 'unbekannt';
}

/**
 * Warum dieser Installer gerade nicht arbeiten darf: er kennt das Schema nicht, oder das Cockpit meldet eine andere Version, als er
 * selbst hat (beim Update wurde nur eines der beiden Images getauscht). Ohne Meldung des Cockpits gibt es nichts zu vergleichen.
 */
async function hindernisLesen(kern: pg.Pool, version: string): Promise<string | undefined> {
  const { unbekannt } = await migrationsstand(kern);
  if (unbekannt.length > 0) {
    return `Die Datenbank ist neuer als dieses Image (${unbekannt.join(', ')}).`;
  }
  const cockpit = anzeigeVersion((await instanzLesen(kern))?.version);
  return cockpit === undefined || cockpit === version ? undefined : `Das Cockpit läuft mit Version ${cockpit}, der Installer mit ${version}.`;
}

async function arbeitenMitSperre(o: DienstOptionen, sperre: pg.Client, verloren: AbortController): Promise<void> {
  const verbindungen = verbindungenErstellen(o);
  const kappen = (): void => verbindungen.kappen();
  verloren.signal.addEventListener('abort', kappen, { once: true });
  const { zugaenge } = verbindungen;
  const stand: Stand = { geprueft: false, hindernis: undefined };
  // Auch während eines langen Schritts: die Sperre noch da, und das Cockpit sieht den Installer.
  const melder = setInterval(() => {
    sperre.query('SELECT 1').catch(() => verloren.abort());
    if (stand.geprueft && stand.hindernis === undefined) {
      installerMelden(zugaenge.kern, o.version).catch((fehler: unknown) => o.log.warn({ grund: grundAus(fehler) }, 'Installer: Meldung gescheitert'));
    }
  }, o.meldeMs ?? MELDE_MS);
  try {
    // Ohne Sperre wird nichts angefasst.
    verloren.signal.throwIfAborted();
    await modulRollenSperren(zugaenge.installer);
    o.log.info({ version: o.version }, 'Installer arbeitet');
    await schritte(o, verbindungen, stand, verloren.signal);
  } finally {
    clearInterval(melder);
    verbindungen.kappen();
  }
  if (!verloren.signal.aborted) {
    await zumSchlussSperren(o);
  }
}

/** Was die Meldung im Takt von den Schritten wissen muss. */
interface Stand {
  /** Erst nach der ersten Prüfung sagt `hindernis: undefined`, dass er arbeiten darf. */
  geprueft: boolean;
  hindernis: string | undefined;
}

/** Prüft vor jedem Schritt, ob gearbeitet werden darf; ins Log kommt nur der Wechsel. */
async function darfArbeiten(o: DienstOptionen, kern: pg.Pool, stand: Stand): Promise<boolean> {
  const hindernis = await hindernisLesen(kern, o.version);
  stand.geprueft = true;
  if (hindernis !== stand.hindernis) {
    stand.hindernis = hindernis;
    if (hindernis === undefined) {
      o.log.info({}, 'Installer arbeitet wieder');
    } else {
      o.log.error({ grund: hindernis }, 'Installer angehalten: bringen Sie cockpit und cockpit-installer auf dasselbe Image');
    }
  }
  return hindernis === undefined;
}

/** Schritt um Schritt, bis zum Stoppsignal oder zum Verlust der Sperre. */
async function schritte(o: DienstOptionen, { zugaenge, gekappt }: Verbindungen, stand: Stand, verloren: AbortSignal): Promise<void> {
  const abh: LaufAbhaengigkeiten = {
    zugaenge,
    holen: o.holen,
    log: o.log,
    version: o.version,
    pausen: new Map(),
    grenzen: o.grenzen ?? STANDARD_GRENZEN,
    fremderCode: o.fremderCode ?? [],
    zugang: o.zugang,
    code: o.modulverzeichnis === undefined ? undefined : { ordner: o.modulverzeichnis, log: o.log, abbruch: gekappt },
  };
  const schritt = async (): Promise<void> => {
    try {
      // Vor der Prüfung der Hindernisse: auf einer neueren Datenbank ruhte sonst nach 60 Tagen ein bezahltes Modul.
      await lizenzSchritt(abh, new Date()).catch((fehler: unknown) => o.log.warn({ grund: grundAus(fehler) }, 'Installer: Lizenz nicht gelesen'));
      if (await darfArbeiten(o, zugaenge.kern, stand)) {
        await laufSchritt(abh, new Date());
      }
    } catch (fehler) {
      o.log.error({ grund: grundAus(fehler) }, 'Installer: Schritt gescheitert');
    }
  };
  const ende = AbortSignal.any([o.signal, verloren]);
  while (!ende.aborted) {
    await abwarten(schritt(), o.signal, verloren, o.stoppMs ?? STOPP_MS);
    await pause(o.taktMs ?? TAKT_MS, ende);
  }
}

/** Beim geordneten Ende, noch unter der Sperre: kein Schritt kann mehr eine Modulrolle öffnen. */
async function zumSchlussSperren(o: DienstOptionen): Promise<void> {
  const verbindungen = verbindungenErstellen(o);
  try {
    await modulRollenSperren(verbindungen.zugaenge.installer);
    o.log.info({}, 'Installer beendet');
  } catch (fehler) {
    o.log.error({ grund: grundAus(fehler) }, 'Installer: Modulrollen beim Beenden nicht gesperrt');
  } finally {
    verbindungen.kappen();
  }
}

/** `pg` nennt die Leitung nicht in seinen Typen. */
function leitungTrennen(client: pg.ClientBase): void {
  (client as unknown as { connection: { stream: { destroy(): void } } }).connection.stream.destroy();
}

export interface Verbindungen {
  readonly zugaenge: Zugaenge;
  /** Bricht ab, sobald gekappt ist: Dann schreibt ein Schritt auch nicht mehr ins Modulverzeichnis. */
  readonly gekappt: AbortSignal;
  /** Trennt jede Leitung sofort; danach lässt sich keine neue mehr öffnen. */
  kappen(): void;
}

export function verbindungenErstellen(o: Pick<DienstOptionen, 'installerUrl' | 'kernUrl' | 'leserRolle' | 'log'>): Verbindungen {
  const offen = new Set<pg.ClientBase>();
  const ende = new AbortController();
  const gekappt = ende.signal;
  const merken = (client: pg.ClientBase): void => {
    // Eine gekappte oder verlorene Leitung meldet die laufende Abfrage; ohne Empfänger endete der Prozess.
    client.on('error', () => undefined);
    // War sie beim Kappen noch im Aufbau, gäbe der Pool sie trotz `end` noch heraus.
    if (gekappt.aborted) {
      leitungTrennen(client);
      return;
    }
    offen.add(client);
    client.on('end', () => offen.delete(client));
  };
  const poolBauen = (connectionString: string): pg.Pool => {
    const pool = new pg.Pool({ connectionString, max: 3, application_name: NAME, connectionTimeoutMillis: VERBINDEN_MS, keepAlive: true });
    pool.on('connect', merken);
    pool.on('remove', (client) => offen.delete(client));
    pool.on('error', (fehler) => o.log.warn({ grund: grundAus(fehler) }, 'Installer: ruhende Verbindung abgebrochen'));
    return pool;
  };
  const installer = poolBauen(o.installerUrl);
  const kern = poolBauen(o.kernUrl);
  const verbinden = verbindenAlsErstellen(o.installerUrl);
  return {
    zugaenge: {
      installer,
      kern,
      leserRolle: o.leserRolle,
      verbindenAls: async (rolle, passwort) => {
        const client = await verbinden(rolle, passwort);
        merken(client);
        if (gekappt.aborted) {
          throw new Error('Der Installer hat die Sperre abgegeben.');
        }
        return client;
      },
    },
    gekappt,
    kappen: () => {
      if (gekappt.aborted) {
        return;
      }
      ende.abort();
      // `end` zuerst: danach nimmt der Pool nichts mehr an.
      void installer.end().catch(() => undefined);
      void kern.end().catch(() => undefined);
      offen.forEach(leitungTrennen);
    },
  };
}
