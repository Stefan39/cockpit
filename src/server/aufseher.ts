/**
 * Der Aufseher (COPI-261): Mit `COCKPIT_MODULVERZEICHNIS` startet der Einstieg des Cockpits diesen kleinen Prozess, und der startet
 * dieselbe Datei noch einmal als Kind, das eigentliche Cockpit. Er braucht keinen Docker-Socket: Er startet das Kind neu, wenn
 * `stand.json` eine neue Nummer trägt, und beendet eines, das hängt, etwa in einer Endlosschleife eines Moduls. PID 1 könnte
 * das nicht mit sich selbst.
 *
 * Er liest nur `stand.json`, hat keine Datenbankverbindung und lädt nie Modulcode. Nach dem dritten Absturz in fünf Minuten startet er
 * das Kind mit `COCKPIT_CODE_AUS=ja`, bis sich der Stand ändert.
 *
 * Als Absturz zählt nur ein Ende, an dem ein Modul schuld sein kann, also nach dem ersten `laden`; dann aber jedes, auch mit Exit 3.
 * Endet das Kind vorher (Datenbank weg, Schema passt nicht), endet er mit dessen Code, und Docker entscheidet wie ohne ihn.
 *
 * Kind → Aufseher:
 *   { art: 'lebt' }            ab dem Start alle 5 Sekunden aus dem Hauptthread
 *   { art: 'stand', nummer }   welchen Stand es gelesen hat; leer, wenn keinen
 *   { art: 'laden' }           vor jedem Modul
 *   { art: 'bereit' }          es lauscht
 */
import { fork, type ChildProcess } from 'node:child_process';
import { standLesen } from '../module/code/verzeichnis.js';
import { STILLE_MS } from '../module/code/zeiten.js';
import { jsonLog } from './json-log.js';
import { lizenzschluesselEntfernen } from './lizenzschluessel.js';

const LEBT_TAKT_MS = 5_000;
const ABSTUERZE_HOECHSTENS = 3;

/** Woran sich ein Kind erkennt; `ohne-code` heißt: der Aufseher hat den Code abgeschaltet, nicht der Betreiber. */
const KENNZEICHEN = 'COCKPIT_AUFSEHER';
const OHNE_CODE = 'ohne-code';

const ZEITEN = {
  /** So oft prüft er Stand und Lebenszeichen. */
  taktMs: 2_000,
  /** So lange darf ein Kind schweigen, das sich schon einmal gemeldet hat. */
  stilleMs: STILLE_MS,
  /** So lange darf es bis `bereit` dauern, gerechnet ab dem Start und neu ab jedem Modul. */
  bereitMs: 90_000,
  /** Zwischen `SIGTERM` und `SIGKILL`. */
  fristMs: 10_000,
  fensterMs: 5 * 60_000,
  /** Vor dem ersten Neustart nach einem Absturz; danach jeweils das Dreifache, höchstens `pauseHoechstensMs`. */
  pauseMs: 1_000,
  pauseHoechstensMs: 5_000,
};

export interface AufseherOptionen {
  /** Das Modulverzeichnis. */
  readonly ordner: string;
  /** Nur für Tests. */
  readonly zeiten?: Partial<typeof ZEITEN>;
}

type Nachricht = { readonly art: 'lebt' | 'laden' | 'bereit' } | { readonly art: 'stand'; readonly nummer: string };

interface Kind {
  readonly prozess: ChildProcess;
  /** Der Stand, den es gelesen hat; vorher liest es ihn erst noch. */
  nummer: string | undefined;
  /** Ab hier kann Modulcode gelaufen sein. */
  laedt: boolean;
  bereit: boolean;
  gemeldet: boolean;
  /** Gezählt in Takten statt nach der Uhr: ein angehaltener Container (`docker pause`) gilt so nicht als Hänger. */
  stilleMs: number;
  /** Seit dem Start oder dem letzten Modul, ebenso in Takten. */
  startMs: number;
  /** Beendet wegen eines neuen Stands: kein Absturz. */
  gewollt: boolean;
  frist?: NodeJS.Timeout;
}

/** Startet `einstieg` als Kind und beaufsichtigt es, bis der Prozess endet. */
export function aufseherStarten(einstieg: string, { ordner, zeiten }: AufseherOptionen): void {
  // Das Kind erbt die Umgebung: der Schlüssel des Installers geht nicht mit.
  lizenzschluesselEntfernen();
  const zeit = { ...ZEITEN, ...zeiten };
  const vonHandAus = process.env.COCKPIT_CODE_AUS === 'ja';
  let kind: Kind | undefined;
  /** Der Stand, für den `ohneCode` und `abstuerze` gelten. */
  let nummer: string | undefined;
  let ohneCode = false;
  let abstuerze: number[] = [];
  let endet = false;
  let standDefekt = false;

  function beenden(laufend: Kind, signal: NodeJS.Signals = 'SIGTERM'): void {
    laufend.prozess.kill(signal);
    laufend.frist ??= setTimeout(() => laufend.prozess.kill('SIGKILL'), zeit.fristMs);
  }

  /** Mit einem neuen Stand beginnt die Zählung neu. Ein leerer (unlesbar oder ohne Datei) ändert daran nichts. */
  function standMerken(gelesen: string): void {
    if (gelesen !== '' && gelesen !== nummer) {
      nummer = gelesen;
      ohneCode = false;
      abstuerze = [];
    }
  }

  /** Zählt den Absturz und nennt die Pause bis zum nächsten Start. */
  function absturzZaehlen(): number {
    const jetzt = performance.now();
    abstuerze = [...abstuerze.filter((zeitpunkt) => jetzt - zeitpunkt < zeit.fensterMs), jetzt];
    if (abstuerze.length >= ABSTUERZE_HOECHSTENS && !ohneCode && !vonHandAus) {
      ohneCode = true;
      jsonLog.error({}, 'Aufseher: drei Abstürze in fünf Minuten, das Cockpit startet ohne Modulcode, bis sich stand.json ändert');
      // Kurz: Fehlt nur die Datenbank, scheitert auch dieser Start, und Docker beginnt mit einem Aufseher von vorn, der den Code wieder lädt.
      return zeit.pauseMs;
    }
    return Math.min(zeit.pauseMs * 3 ** (abstuerze.length - 1), zeit.pauseHoechstensMs);
  }

  function geendet(beendet: Kind, code: number | null, signal: NodeJS.Signals | null): void {
    if (beendet !== kind) {
      return;
    }
    clearTimeout(beendet.frist);
    kind = undefined;
    if (endet) {
      process.exit(0);
    }
    if (beendet.gewollt) {
      void starten();
      return;
    }
    // Hat er den Code abgeschaltet, bleibt er nach einem gelungenen Start: Ein neuer Aufseher lüde das Modul wieder.
    if (!beendet.laedt && !(ohneCode && beendet.bereit)) {
      jsonLog.error({ code, signal }, 'Aufseher: das Cockpit endete, ohne Modulcode geladen zu haben; der Aufseher endet auch');
      process.exit(code ?? 1);
    }
    jsonLog.error({ code, signal }, 'Aufseher: das Cockpit ist abgestürzt');
    setTimeout(() => void starten(), absturzZaehlen());
  }

  async function starten(): Promise<void> {
    const stand = await standLesen(ordner);
    if (endet) {
      return;
    }
    standMerken(stand.nummer);
    const prozess = fork(einstieg, process.argv.slice(2), {
      env: { ...process.env, [KENNZEICHEN]: ohneCode ? OHNE_CODE : 'ja', ...(ohneCode ? { COCKPIT_CODE_AUS: 'ja' } : {}) },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    const neu: Kind = { prozess, nummer: undefined, laedt: false, bereit: false, gemeldet: false, stilleMs: 0, startMs: 0, gewollt: false };
    kind = neu;
    prozess.on('message', (nachricht) => {
      neu.gemeldet = true;
      neu.stilleMs = 0;
      nachrichtVerarbeiten(neu, nachricht);
    });
    // `close` statt `exit`: erst dann ist auch die letzte Nachricht da.
    prozess.once('close', (code, signal) => geendet(neu, code, signal));
    prozess.on('error', (fehler: NodeJS.ErrnoException) => {
      jsonLog.error({ grund: fehler.code ?? fehler.name }, 'Aufseher: Fehler am Prozess des Cockpits');
      if (prozess.pid === undefined) {
        // Nicht gestartet: `close` kommt dann nicht sicher.
        geendet(neu, null, null);
      }
    });
  }

  /** Auch Modulcode kann im Kind senden: Was keine der Nachrichten ist, zählt nur als Lebenszeichen, ebenso ein `stand` nach dem ersten `laden`. */
  function nachrichtVerarbeiten(von: Kind, nachricht: unknown): void {
    const { art, nummer: gelesen } = (nachricht ?? {}) as { art?: unknown; nummer?: unknown };
    if (art === 'laden') {
      von.laedt = true;
      von.startMs = 0;
    } else if (art === 'bereit') {
      von.bereit = true;
    } else if (art === 'stand' && !von.laedt && typeof gelesen === 'string') {
      standVomKind(von, gelesen);
    }
  }

  function standVomKind(von: Kind, gelesen: string): void {
    if (ohneCode && gelesen !== '') {
      // Einen neueren Stand soll es mit Code laden: Mit der alten Nummer startet `standPruefen` es neu.
      von.nummer = nummer;
      return;
    }
    von.nummer = gelesen;
    standMerken(gelesen);
  }

  function lebenszeichenPruefen(laufend: Kind): void {
    laufend.startMs += zeit.taktMs;
    laufend.stilleMs += zeit.taktMs;
    const haengt = laufend.gemeldet && laufend.stilleMs > zeit.stilleMs;
    const grund = haengt ? 'antwortet nicht mehr' : !laufend.bereit && laufend.startMs > zeit.bereitMs ? 'war nicht rechtzeitig bereit' : undefined;
    if (grund !== undefined) {
      jsonLog.error({}, `Aufseher: das Cockpit ${grund} und wird beendet`);
      // Wer hängt, hört kein SIGTERM mehr.
      beenden(laufend, haengt ? 'SIGKILL' : 'SIGTERM');
    }
  }

  async function standPruefen(laufend: Kind): Promise<void> {
    let meldung: string | undefined;
    const stand = await standLesen(ordner, (text) => (meldung = text));
    // Ein unlesbarer Stand ändert am laufenden Cockpit nichts.
    const defekt = meldung !== undefined && stand.nummer === '';
    if (defekt && !standDefekt) {
      jsonLog.error({ grund: meldung }, 'Aufseher: Stand der Module nicht lesbar, das laufende Cockpit bleibt');
    }
    standDefekt = defekt;
    if (!defekt && laufend.nummer !== undefined && stand.nummer !== laufend.nummer && laufend === kind && laufend.frist === undefined) {
      jsonLog.info({ stand: stand.nummer }, 'Aufseher: neuer Stand der Module, das Cockpit startet neu');
      laufend.gewollt = true;
      beenden(laufend);
    }
  }

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      endet = true;
      if (kind === undefined) {
        process.exit(0);
      }
      beenden(kind, signal);
    });
  }

  setInterval(() => {
    // Mit laufender Frist ist das Ende schon bestellt.
    if (kind !== undefined && kind.frist === undefined) {
      lebenszeichenPruefen(kind);
      void standPruefen(kind);
    }
  }, zeit.taktMs);
  void starten();
}

/** Ob dieser Prozess das Kind eines Aufsehers ist. */
export function istKind(): boolean {
  return process.env[KENNZEICHEN] !== undefined && process.send !== undefined;
}

/** Ob der Aufseher den Code nach Abstürzen abgeschaltet hat. */
export function vomAufseherAbgeschaltet(): boolean {
  return istKind() && process.env[KENNZEICHEN] === OHNE_CODE;
}

/** Fertig, sobald die Nachricht den Prozess verlassen hat. Ein geschlossener Kanal ist kein Fehler: dass der Aufseher weg ist, sagt `disconnect`. */
function melden(nachricht: Nachricht): Promise<void> {
  return new Promise((fertig) => {
    if (process.send === undefined) {
      fertig();
      return;
    }
    process.send(nachricht, () => fertig());
  });
}

/** Im Kind, als Erstes: Lebenszeichen senden und nie ohne Aufseher weiterlaufen. */
export function lebenszeichenStarten(): void {
  process.on('disconnect', () => process.exit(1));
  void melden({ art: 'lebt' });
  setInterval(() => void melden({ art: 'lebt' }), LEBT_TAKT_MS);
}

/** Im Kind, sobald es den Stand gelesen hat. */
export function standMelden(nummer: string): Promise<void> {
  return melden({ art: 'stand', nummer });
}

/** Im Kind, vor jedem Modul. Erst abwarten, dann laden: Der Code des Moduls kann den Prozess sofort beenden. */
export function ladenMelden(): Promise<void> {
  return melden({ art: 'laden' });
}

/** Im Kind, sobald es lauscht. */
export function bereitMelden(): void {
  void melden({ art: 'bereit' });
}
