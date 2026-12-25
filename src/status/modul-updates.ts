/**
 * Die Karten der Pakete unter Verwaltung → Updates, Reiter „Module" (COPI-261), und die Angaben zum Installer im Reiter „System".
 * Rein, ohne Datenbank; Name, Quelle und Fehler sind Fremdtext.
 */
import semver from 'semver';
import type { InstallerZustand } from '../installer/installer-speicher.js';
import type { PaketStand } from '../installer/quelle-stand-speicher.js';
import { herkunftLesen } from '../installer/quelle.js';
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
  // Die Herkunft hat der Installer geschrieben: ein anderer Host als GitHub ist die private Quelle und nie fremd.
  const gelesen = herkunftLesen(quelle);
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

/** Was zum Installer zu sagen ist: dass er schweigt, und dass seine letzte Meldung eine andere Version nannte. */
function installerWarnung(version: string, cockpit: string | undefined, betreuer: boolean, stumm: boolean): string | undefined {
  const abweichend = cockpit !== undefined && cockpit !== version;
  const gemeldet = betreuer
    ? `Der Installer hat sich zuletzt mit Version ${version} gemeldet, das Cockpit hat Version ${cockpit ?? ''}. Beide Images brauchen dieselbe Version.`
    : 'Der Installer hat sich zuletzt mit einer anderen Version als das Cockpit gemeldet. Bitte wenden Sie sich an Ihren Betreuer.';
  const saetze = [...(stumm ? ['Der Installer meldet sich nicht.'] : []), ...(abweichend ? [gemeldet] : [])];
  return saetze.length === 0 ? undefined : saetze.join(' ');
}

/**
 * Version und letzte Meldung des Installers; ohne eingerichteten Installer nichts. Die Warnung vergleicht wie der Installer selbst
 * (`installer/dienst.ts`); Versionsnummern sieht nur der Betreuer (ADR 13.1).
 */
export function installerAnsicht(
  meldung: { readonly version: string; readonly gemeldetAm: Date } | undefined,
  cockpitRoh: string | undefined,
  { betreuer, stand }: { readonly betreuer: boolean; readonly stand: InstallerZustand },
  jetzt: Date,
) {
  if (meldung === undefined) {
    return undefined;
  }
  const warnung = installerWarnung(meldung.version, anzeigeVersion(cockpitRoh), betreuer, stand !== 'verbunden');
  return { version: betreuer ? meldung.version : undefined, gemeldet: vorText(sekundenSeit(meldung.gemeldetAm, jetzt)), warnung };
}
