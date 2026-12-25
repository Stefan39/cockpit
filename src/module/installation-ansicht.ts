/**
 * Was die Seiten unter Verwaltung → Module aus Prüfung und Antrag zeigen (COPI-261), ohne Datenbank. Alles aus dem Manifest ist
 * Fremdtext: hier entstehen nur Zeichenketten, die die Vorlagen maskieren und nie verlinken.
 */
import { ROLLEN_NAMEN } from '../auth/berechtigung.js';
import type { EingriffStatus } from '../status/eingriff.js';
import type { ModulManifest } from './manifest/schema.js';

export const INSTALLATION_STATUS_TEXT: Readonly<Record<EingriffStatus, string>> = {
  beantragt: 'wartet auf Freigabe',
  freigegeben: 'freigegeben',
  laeuft: 'wird installiert',
  erledigt: 'installiert',
  fehlgeschlagen: 'fehlgeschlagen',
  zurueckgezogen: 'zurückgezogen',
};

/** Was der Installer in `modul_pruefung.schritte` festhält (`installer/lauf.ts`). */
export interface PruefungSchritte {
  readonly version_vorher?: string | null;
  /** Genau dieser Inhalt war bei der Prüfung schon installiert. */
  readonly unveraendert?: boolean;
  /** Alle Migrationen des Pakets, nicht nur die offenen; leer bei unverändertem Inhalt. */
  readonly migrationen?: readonly string[];
  readonly views?: readonly string[];
  readonly agentenrolle?: string | null;
  /** Nur bei einem Modul mit `code`. */
  readonly code?: { readonly signatur: 'gueltig' | 'keine' };
}

const SCHWERE_TEXT = { info: 'Info', achtung: 'Achtung', stoerung: 'Störung', sicherheit: 'Sicherheit' } as const;
const EINSTELLUNG_TEXT = { text: 'Text', url: 'Adresse', zahl: 'Zahl', auswahl: 'Auswahl', schalter: 'Schalter', secret: 'Geheimnis' } as const;

/** Was das Modul und sein Agent dürfen, je ein Satz. */
function rechteSaetze(manifest: ModulManifest, agentenrolle: string | null | undefined): string[] {
  const block = manifest.ansicht;
  const schema = block?.fach?.schema;
  // Eigener Code läuft im Prozess des Cockpits: die Datenbankrolle schützt dort nur vor Versehen.
  const grenze =
    manifest.code === undefined ? 'das Modul schreibt nur in diesem Bereich, die eigenen Daten des Cockpits kann es nicht lesen.' : 'dort liegen seine Daten. Den eigenen Code hält diese Grenze nicht auf.';
  const agent = manifest.agenten.find((eintrag) => eintrag.datenbank === true);
  const rollen = block?.rollen ?? manifest.code?.rollen;
  return [
    ...(schema === undefined ? [] : [`Eigener Datenbankbereich „${schema}“: ${grenze}`]),
    ...(agent === undefined || !agentenrolle ? [] : [`Der Agent „${agent.name}“ arbeitet mit der eigenen Datenbankrolle ${agentenrolle} in diesem Bereich.`]),
    ...(rollen === undefined ? [] : [`Sichtbar für: ${rollen.map((rolle) => ROLLEN_NAMEN[rolle]).join(', ')}`]),
    ...(manifest.code?.liest?.includes('pipeline') === true ? ['Dieses Modul liest die Daten der Entwicklungs-Pipeline.'] : []),
    ...manifest.rechte.map((recht) => `Modulrecht „${recht.name}“: ${recht.beschreibung}`),
    ...manifest.ereignisse.map((ereignis) => `Darf Meldungen schicken: „${ereignis.name}“ (${SCHWERE_TEXT[ereignis.schwere]})`),
    ...(block?.auftraege ?? []).map((auftrag) => `Darf ein anderes Modul beauftragen: ${auftrag.an}`),
    ...(manifest.bietet ?? []).map((faehigkeit) => `Andere Module dürfen es beauftragen: „${faehigkeit.name}“`),
  ];
}

export interface RechtZeile {
  readonly text: string;
  /** Gegenüber der installierten Version neu. */
  readonly neu: boolean;
}

export function paketAnsicht(manifest: ModulManifest, schritte: PruefungSchritte, bisher: ModulManifest | undefined) {
  const alt = bisher === undefined ? undefined : new Set(rechteSaetze(bisher, schritte.agentenrolle));
  return {
    name: manifest.name,
    version: manifest.version,
    herausgeber: manifest.herausgeber,
    lizenz: manifest.lizenz,
    versionVorher: schritte.version_vorher ?? undefined,
    // Dieselbe Version mit anderem Inhalt gibt es nur gegenüber einem von Hand eingespielten Modul.
    uebernahme: schritte.version_vorher === manifest.version && schritte.unveraendert !== true,
    rechte: rechteSaetze(manifest, schritte.agentenrolle).map((text): RechtZeile => ({ text, neu: alt !== undefined && !alt.has(text) })),
    einstellungen: manifest.einstellungen.map((e) => `${e.label} (${EINSTELLUNG_TEXT[e.typ]}${e.pflicht === true ? ', Pflicht' : ''})`),
    agenten: manifest.agenten.map((agent) => `${agent.name}: ${agent.zweck}`),
    views: schritte.views ?? [],
    migrationen: schritte.migrationen ?? [],
  };
}
