/**
 * Die Karten der Pakete unter Verwaltung → Updates, Reiter „Module" (COPI-261), und die Angaben zum Installer im Reiter „System".
 * Rein, ohne Datenbank; Name, Quelle und Fehler sind Fremdtext.
 */
import semver from 'semver';
import type { InstallerZustand } from '../installer/installer-speicher.js';
import type { PaketStand } from '../installer/quelle-stand-speicher.js';
import { quelleLesen } from '../installer/quelle.js';
import { anzeigeVersion } from './instanz.js';
import { vorText } from './zustand.js';

const GRUND_ANTRAG = 'Für dieses Modul ist schon eine Installation oder ein Update offen.';
const GRUND_INSTALLER = 'Der Installer meldet sich nicht, deshalb lässt sich das Update gerade nicht prüfen.';

/** Ob die Karte „Update prüfen" anbietet; daran hängt auch der Hinweispunkt in der Navigation. */
export function paketAngebot(stand: PaketStand, installer: InstallerZustand): stand is PaketStand & { readonly neueste: string } {
  return stand.neueste !== undefined && !stand.antragOffen && installer === 'verbunden';
}

/** Was man vor dem Prüfen wissen sollte: ein Sprung der Hauptversion und eine fremde Quelle. */
function hinweise({ neueste, installiert, quelle }: PaketStand): string[] {
  const gelesen = quelleLesen(`https://${quelle}`);
  return [
    ...(neueste !== undefined && semver.major(neueste) > semver.major(installiert) ? ['Neue Hauptversion: Sie kann Gewohntes ändern.'] : []),
    ...(gelesen.ok && !gelesen.fremd ? [] : ['Fremde Quelle: Installieren kann das nur ein Betriebs-Admin.']),
  ];
}

function sekundenSeit(zeitpunkt: Date, jetzt: Date): number {
  return Math.max(0, (jetzt.getTime() - zeitpunkt.getTime()) / 1000);
}

export function paketKarte(stand: PaketStand, name: string, installer: InstallerZustand, jetzt: Date) {
  const { kennung, installiert, quelle, neueste, geprueftAm, fehler, antragOffen } = stand;
  const angebot = paketAngebot(stand, installer);
  return {
    kennung,
    name,
    installiert,
    quelle,
    neueste: neueste ?? (geprueftAm === undefined ? 'noch nicht bekannt' : 'keine neuere gefunden'),
    geprueft: geprueftAm === undefined ? 'noch nie' : vorText(sekundenSeit(geprueftAm, jetzt)),
    fehler,
    hinweise: neueste === undefined ? [] : hinweise(stand),
    pruefen: angebot,
    grund: neueste === undefined || angebot ? undefined : antragOffen ? GRUND_ANTRAG : GRUND_INSTALLER,
  };
}

/**
 * Version und letzte Meldung des Installers; ohne eingerichteten Installer nichts. Die Warnung vergleicht wie der Installer selbst
 * (`installer/dienst.ts`); Versionsnummern sieht nur der Betreuer (ADR 13.1).
 */
export function installerAnsicht(meldung: { readonly version: string; readonly gemeldetAm: Date } | undefined, cockpitRoh: string | undefined, betreuer: boolean, jetzt: Date) {
  if (meldung === undefined) {
    return undefined;
  }
  const cockpit = anzeigeVersion(cockpitRoh);
  const abweichend = cockpit !== undefined && cockpit !== meldung.version;
  const warnung = betreuer
    ? `Der Installer läuft mit Version ${meldung.version}, das Cockpit mit ${cockpit ?? ''}. Solange arbeitet er nicht: Beide Images brauchen dieselbe Version.`
    : 'Der Installer läuft in einer anderen Version als das Cockpit und arbeitet deshalb nicht. Bitte wenden Sie sich an Ihren Betreuer.';
  return { version: betreuer ? meldung.version : undefined, gemeldet: vorText(sekundenSeit(meldung.gemeldetAm, jetzt)), warnung: abweichend ? warnung : undefined };
}
