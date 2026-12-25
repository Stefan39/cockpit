/**
 * Der Aufseher (COPI-261): Mit `COCKPIT_MODULVERZEICHNIS` startet der Einstieg des Cockpits diesen kleinen Prozess, und der startet
 * dieselbe Datei noch einmal als Kind, das eigentliche Cockpit. Er braucht keinen Docker-Socket: Er startet das Kind neu, wenn
 * `stand.json` eine neue Nummer trägt, und beendet eines, das hängt, etwa in einer Endlosschleife eines Moduls. PID 1 könnte
 * das nicht mit sich selbst.
 *
 * Er liest nur `stand.json`, hat keine Datenbankverbindung und lädt nie Modulcode. Nach dem dritten Absturz in fünf Minuten startet er
 * das Kind mit `COCKPIT_CODE_AUS=ja`, bis sich der Stand ändert. Startet es auch so nicht, liegt es nicht an einem Modul: dann endet er
 * mit dem Code des Kindes, und Docker entscheidet wie ohne ihn.
 *
 * Kind → Aufseher: `{ art: 'bereit' }` nach dem Lauschen, `{ art: 'lebt' }` ab dem Start alle 5 Sekunden aus dem Hauptthread.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { standLesen } from '../module/code/verzeichnis.js';
import { jsonLog } from './json-log.js';

const EXIT_SCHEMA_NICHT_AUF_STAND = 3;
const LEBT_TAKT_MS = 5_000;
const ABSTUERZE_HOECHSTENS = 3;

/** Woran sich ein Kind erkennt; `ohne-code` heißt: der Aufseher hat den Code abgeschaltet, nicht der Betreiber. */
const KENNZEICHEN = 'COCKPIT_AUFSEHER';
const OHNE_CODE = 'ohne-code';

const ZEITEN = {
  /** So oft prüft er Stand und Lebenszeichen. */
  taktMs: 2_000,
  /** So lange darf ein Kind schweigen, das sich schon einmal gemeldet hat. */
  stilleMs: 30_000,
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

interface Kind {
  readonly prozess: ChildProcess;
  bereit: boolean;
  gemeldet: boolean;
  /** Gezählt in Takten statt nach der Uhr: ein angehaltener Container (`docker pause`) gilt so nicht als Hänger. */
  stilleMs: number;
  startMs: number;
  /** Beendet wegen eines neuen Stands: kein Absturz. */
  gewollt: boolean;
  frist?: NodeJS.Timeout;
}

/** Startet `einstieg` als Kind und beaufsichtigt es, bis der Prozess endet. */
export function aufseherStarten(einstieg: string, { ordner, zeiten }: AufseherOptionen): void {
  const zeit = { ...ZEITEN, ...zeiten };
  const vonHandAus = process.env.COCKPIT_CODE_AUS === 'ja';
  let kind: Kind | undefined;
  let nummer: string | undefined;
  let ohneCode = false;
  let abstuerze: number[] = [];
  let endet = false;
  let standDefekt = false;

  function beenden(laufend: Kind, signal: NodeJS.Signals = 'SIGTERM'): void {
    laufend.prozess.kill(signal);
    laufend.frist ??= setTimeout(() => laufend.prozess.kill('SIGKILL'), zeit.fristMs);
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
    clearTimeout(beendet.frist);
    kind = undefined;
    if (endet) {
      process.exit(0);
    }
    if (code === EXIT_SCHEMA_NICHT_AUF_STAND) {
      process.exit(code);
    }
    if (beendet.gewollt) {
      void starten();
      return;
    }
    jsonLog.error({ code, signal }, 'Aufseher: das Cockpit ist abgestürzt');
    if ((ohneCode || vonHandAus) && !beendet.bereit) {
      process.exit(code ?? 1);
    }
    setTimeout(() => void starten(), absturzZaehlen());
  }

  async function starten(): Promise<void> {
    const stand = await standLesen(ordner);
    if (endet) {
      return;
    }
    if (stand.nummer !== nummer) {
      nummer = stand.nummer;
      ohneCode = false;
      abstuerze = [];
    }
    const prozess = fork(einstieg, process.argv.slice(2), {
      env: { ...process.env, [KENNZEICHEN]: ohneCode ? OHNE_CODE : 'ja', ...(ohneCode ? { COCKPIT_CODE_AUS: 'ja' } : {}) },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    const neu: Kind = { prozess, bereit: false, gemeldet: false, stilleMs: 0, startMs: 0, gewollt: false };
    kind = neu;
    prozess.on('message', (nachricht) => {
      neu.gemeldet = true;
      neu.stilleMs = 0;
      neu.bereit ||= (nachricht as { art?: unknown } | null)?.art === 'bereit';
    });
    prozess.once('exit', (code, signal) => geendet(neu, code, signal));
    prozess.on('error', (fehler: NodeJS.ErrnoException) => {
      jsonLog.error({ grund: fehler.code ?? fehler.name }, 'Aufseher: Fehler am Prozess des Cockpits');
      if (prozess.pid === undefined) {
        // Nicht gestartet: `exit` kommt dann nicht.
        geendet(neu, null, null);
      }
    });
  }

  function lebenszeichenPruefen(laufend: Kind): void {
    laufend.startMs += zeit.taktMs;
    laufend.stilleMs += zeit.taktMs;
    const grund =
      laufend.gemeldet && laufend.stilleMs > zeit.stilleMs
        ? 'antwortet nicht mehr'
        : !laufend.bereit && laufend.startMs > zeit.bereitMs
          ? 'war nicht rechtzeitig bereit'
          : undefined;
    if (grund !== undefined) {
      jsonLog.error({}, `Aufseher: das Cockpit ${grund} und wird beendet`);
      beenden(laufend);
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
    if (!defekt && stand.nummer !== nummer && laufend === kind && laufend.frist === undefined) {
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

function melden(art: 'bereit' | 'lebt'): void {
  // Ohne Rückruf würfe ein geschlossener Kanal; dass der Aufseher weg ist, sagt `disconnect`.
  process.send?.({ art }, () => undefined);
}

/** Im Kind, als Erstes: Lebenszeichen senden und nie ohne Aufseher weiterlaufen. */
export function lebenszeichenStarten(): void {
  process.on('disconnect', () => process.exit(1));
  melden('lebt');
  setInterval(() => melden('lebt'), LEBT_TAKT_MS);
}

/** Im Kind, sobald es lauscht. */
export function bereitMelden(): void {
  melden('bereit');
}
