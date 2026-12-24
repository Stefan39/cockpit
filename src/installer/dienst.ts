/**
 * Der Installer als Dienst (COPI-261): wartet auf die Sperre, sperrt liegen gebliebene Modulrollen und arbeitet dann Schritt für
 * Schritt (`lauf.ts`).
 *
 * Die Sperre ist ein `pg_advisory_lock` auf einer eigenen Verbindung; eine Amtszeit reicht vom Erlangen bis zum Verlust. Alle anderen
 * Verbindungen gehören zur Amtszeit und werden mit ihr gekappt: ein Schritt, der dann noch läuft, kann nichts mehr schreiben, sein
 * Antrag bleibt in Arbeit und wird in der nächsten Amtszeit fortgesetzt.
 */
import { setTimeout as warten } from 'node:timers/promises';
import pg from 'pg';
import { kurzText, STANDARD_GRENZEN, type Grenzen, type Zugaenge } from './einspielen.js';
import { installerMelden } from './installer-speicher.js';
import { laufSchritt, type LaufAbhaengigkeiten, type Log } from './lauf.js';
import { modulRollenSperren, verbindenAlsErstellen } from './rollen.js';

const TAKT_MS = 5000;
/** Das Cockpit hält den Installer nach zwei Minuten ohne Meldung für weg. */
const MELDE_MS = 20_000;
/** So lange darf der laufende Schritt nach dem Stoppsignal noch brauchen; die Compose-Datei lässt dafür 60 Sekunden. */
const STOPP_MS = 30_000;
const VERBINDEN_MS = 10_000;
const NAME = 'cockpit-installer';
/** Ein Schlüssel für den Advisory-Lock; er gilt je Datenbank. */
const SPERRE = 'cockpit.installer';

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

function sobaldAbgebrochen(signal: AbortSignal): Promise<void> {
  return new Promise((fertig) => {
    if (signal.aborted) {
      fertig();
    }
    signal.addEventListener('abort', () => fertig(), { once: true });
  });
}

async function amtszeit(o: DienstOptionen): Promise<void> {
  const verloren = new AbortController();
  const sperre = new pg.Client({
    connectionString: o.installerUrl,
    application_name: `${NAME}-sperre`,
    keepAlive: true,
    connectionTimeoutMillis: VERBINDEN_MS,
    query_timeout: VERBINDEN_MS,
  });
  sperre.on('error', () => verloren.abort());
  sperre.on('end', () => verloren.abort());
  await sperre.connect();
  try {
    if (!(await sperreErlangen(o, sperre))) {
      return;
    }
    await arbeitenMitSperre(o, sperre, verloren);
  } finally {
    await sperre.end().catch(() => undefined);
  }
}

/** Wartet still, solange ein anderer Installer arbeitet; `false` beim Stoppsignal. */
async function sperreErlangen(o: DienstOptionen, sperre: pg.Client): Promise<boolean> {
  while (!o.signal.aborted) {
    const ergebnis = await sperre.query<{ frei: boolean }>('SELECT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtext($1)) AS frei', [SPERRE]);
    if (ergebnis.rows[0]?.frei === true) {
      return true;
    }
    await pause(o.taktMs ?? TAKT_MS, o.signal);
  }
  return false;
}

async function arbeitenMitSperre(o: DienstOptionen, sperre: pg.Client, verloren: AbortController): Promise<void> {
  const verbindungen = verbindungenErstellen(o);
  const kappen = (): void => verbindungen.kappen();
  verloren.signal.addEventListener('abort', kappen, { once: true });
  const { zugaenge } = verbindungen;
  // Auch während eines langen Schritts: die Sperre noch da, und das Cockpit sieht den Installer.
  const melder = setInterval(() => {
    sperre.query('SELECT 1').catch(() => verloren.abort());
    installerMelden(zugaenge.kern, o.version).catch((fehler: unknown) => o.log.warn({ grund: grundAus(fehler) }, 'Installer: Meldung gescheitert'));
  }, o.meldeMs ?? MELDE_MS);
  try {
    // Ohne Sperre wird nichts angefasst.
    verloren.signal.throwIfAborted();
    await modulRollenSperren(zugaenge.installer);
    o.log.info({ version: o.version }, 'Installer arbeitet');
    await schritte(o, zugaenge, verloren.signal);
  } finally {
    clearInterval(melder);
    verbindungen.kappen();
  }
  if (!verloren.signal.aborted) {
    await zumSchlussSperren(o);
  }
}

/** Schritt um Schritt, bis zum Stoppsignal oder zum Verlust der Sperre. */
async function schritte(o: DienstOptionen, zugaenge: Zugaenge, verloren: AbortSignal): Promise<void> {
  const abh: LaufAbhaengigkeiten = {
    zugaenge,
    holen: o.holen,
    log: o.log,
    version: o.version,
    pausen: new Map(),
    grenzen: o.grenzen ?? STANDARD_GRENZEN,
  };
  const ende = AbortSignal.any([o.signal, verloren]);
  // `any` je Amtszeit: die Empfänger hängen nicht für immer am Signal des Aufrufers.
  const fristAbgelaufen = sobaldAbgebrochen(AbortSignal.any([o.signal])).then(() => warten(o.stoppMs ?? STOPP_MS));
  const abgebrochen = Promise.race([fristAbgelaufen, sobaldAbgebrochen(verloren)]);
  while (!ende.aborted) {
    const schritt = laufSchritt(abh, new Date()).then(
      () => undefined,
      (fehler: unknown) => o.log.error({ grund: grundAus(fehler) }, 'Installer: Schritt gescheitert'),
    );
    await Promise.race([schritt, abgebrochen]);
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

interface Verbindungen {
  readonly zugaenge: Zugaenge;
  /** Trennt jede Leitung sofort; danach lässt sich keine neue mehr öffnen. */
  kappen(): void;
}

function verbindungenErstellen(o: DienstOptionen): Verbindungen {
  const offen = new Set<pg.ClientBase>();
  let gekappt = false;
  const merken = (client: pg.ClientBase): void => {
    offen.add(client);
    // Eine gekappte oder verlorene Leitung meldet die laufende Abfrage; ohne Empfänger endete der Prozess.
    client.on('error', () => undefined);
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
        if (gekappt) {
          leitungTrennen(client);
          throw new Error('Der Installer hat die Sperre abgegeben.');
        }
        merken(client);
        return client;
      },
    },
    kappen: () => {
      if (gekappt) {
        return;
      }
      gekappt = true;
      // `end` zuerst: danach nimmt der Pool nichts mehr an.
      void installer.end().catch(() => undefined);
      void kern.end().catch(() => undefined);
      offen.forEach(leitungTrennen);
    },
  };
}
