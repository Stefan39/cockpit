/**
 * Wie es um den Code eines installierten Moduls steht (COPI-261), für Menü und Verwaltung. Maßgeblich ist, was dieser Prozess beim Start
 * geladen und gemeldet hat: Meldungen früherer Starts und früherer Stände zählen nicht.
 */
import type { Abfrager } from '../../auth/protokoll.js';
import { kurzText } from '../../installer/kurztext.js';
import type { CodeErgebnis } from './laden.js';
import { standGemeldet } from './meldung-speicher.js';
import type { CodeStand } from './verzeichnis.js';

/** Der Stand, mit dem dieses Cockpit gestartet ist, und was daraus wurde. Ohne Modulverzeichnis gibt es keinen. */
export interface CodeLauf {
  readonly stand: CodeStand;
  readonly ergebnis: CodeErgebnis;
}

/** `text` steht in der Liste, `hinweis` sagt, was das heißt und was zu tun ist. */
export interface CodeZustand {
  readonly laeuft: boolean;
  readonly text: string;
  readonly hinweis?: string;
}

const GRUND_HOECHSTENS = 200;

const FOLGE = 'Die Seiten mit eigenem Code fehlen solange im Menü, die Daten des Moduls bleiben erhalten.';

const ABGESCHALTET = {
  server: `Auf dem Server ist der Code aller Module von Hand abgeschaltet (COCKPIT_CODE_AUS). ${FOLGE} Einschalten kann ihn Ihr Betreuer.`,
  aufseher: `Das Cockpit ist mit dem Code der Module dreimal in fünf Minuten abgestürzt und läuft deshalb ohne ihn, bis sich ein installiertes Modul ändert. ${FOLGE} Installieren Sie eine korrigierte Version des Moduls, das Sie zuletzt geändert haben, oder wenden Sie sich an Ihren Betreuer.`,
} as const;

function nichtGeladen(grund: string, abhilfe: string): CodeZustand {
  return { laeuft: false, text: `Code nicht geladen: ${kurzText(grund, GRUND_HOECHSTENS)}`, hinweis: `${FOLGE} ${abhilfe}` };
}

/** Der Zustand zum installierten Paket mit dieser Inhaltssumme. Ein Grund aus dem Modul ist Fremdtext: gekürzt, die Ansicht maskiert ihn. */
export function codeZustand(lauf: CodeLauf | undefined, kennung: string, summe: string | undefined): CodeZustand {
  if (lauf === undefined) {
    return nichtGeladen('Auf dem Server ist kein Modulverzeichnis eingerichtet.', 'Bitte wenden Sie sich an Ihren Betreuer.');
  }
  const { stand, ergebnis } = lauf;
  if (ergebnis.abgeschaltet !== undefined) {
    return { laeuft: false, text: 'Code abgeschaltet', hinweis: ABGESCHALTET[ergebnis.abgeschaltet] };
  }
  if (ergebnis.geladen.some((modul) => modul.manifest.kennung === kennung && modul.summe === summe)) {
    return { laeuft: true, text: 'Code läuft' };
  }
  const eintrag = stand.module.find((modul) => modul.kennung === kennung && modul.inhaltSumme === summe);
  const grund = eintrag === undefined ? undefined : ergebnis.gescheitert.find((modul) => modul.kennung === kennung)?.grund;
  return grund === undefined
    ? nichtGeladen('Der Installer hat diese Version noch nicht bereitgestellt.', 'Er holt das innerhalb weniger Minuten nach. Bleibt es dabei, wenden Sie sich an Ihren Betreuer.')
    : nichtGeladen(grund, 'Lassen Sie das Modul noch einmal prüfen und installieren. Bleibt es dabei, wenden Sie sich mit diesem Text an Ihren Betreuer.');
}

export interface VerzeichnisZustand {
  readonly bereit: boolean;
  readonly text: string;
  readonly hinweis?: string;
}

const EINRICHTEN = 'Die Einrichtung steht im Betreuer-Handbuch unter „Ersteinrichtung“, Abschnitt „Volume für Module mit Code“.';

/** `bereit`: Der Installer hat einen Stand geschrieben, auch einen leeren, und ein lauschendes Cockpit hat dessen Nummer gemeldet. */
export async function verzeichnisZustand(db: Abfrager, lauf: CodeLauf | undefined): Promise<VerzeichnisZustand> {
  if (lauf !== undefined && lauf.stand.nummer !== '' && (await standGemeldet(db, lauf.stand.nummer))) {
    return { bereit: true, text: 'Module mit Code: bereit' };
  }
  const grund =
    lauf === undefined
      ? 'Dem Cockpit fehlt das Modulverzeichnis (COCKPIT_MODULVERZEICHNIS).'
      : 'Das Modulverzeichnis ist da, aber der Installer hat darin noch nichts bereitgestellt, oder das Cockpit hat es noch nicht gemeldet.';
  return { bereit: false, text: 'Module mit Code: nicht eingerichtet', hinweis: `${grund} ${EINRICHTEN}` };
}
