/**
 * Modul-Ereignisse in der Glocke (COPI-260, E6): die Ereignisse aktiver Module der Schwere `achtung` oder `stoerung` aus den
 * letzten 7 Tagen, die dieses Konto sehen darf. Die Glocke (`posteingang/lesen.ts`, unter den Meldungen) und die Übersicht
 * „Benachrichtigungen" (`posteingang/benachrichtigungen.ts`) lesen beide hier, damit sie dasselbe zeigen. Ebenso die Ereignisse
 * des Kerns aus `GLOCKE_RECHT_ZIELE` (COPI-261).
 *
 * **Wer was sieht** (geprüft hier mit dem Zugang, nicht der Abfrage vertraut) regelt `modulEreignisFuerKonto` — dieselbe Regel wie
 * für die persönlichen Wege (`wegErlaubt`):
 *
 *   * mit `betrifft`: nur dieses Konto — und nur, solange es das Modul sieht (`modulZugriffErlaubt`). Ein Fachmodul, das ein
 *     Betreuer ohne Freigabe nicht sieht (COPI-134), meldet ihm auch nichts; das Recht der Ereignisart gilt hier nicht, denn das
 *     Ereignis richtet sich ausdrücklich an diese Person (etwa „Deine Idee wurde entschieden" an den Ersteller, F3);
 *   * ohne `betrifft`: jedes Konto, für das `ereignisSichtbar` gilt (Modul sichtbar und, wenn die Ereignisart eines verlangt,
 *     das Modulrecht).
 *
 * Ein Ereignis, dessen Modul inzwischen deaktiviert ist oder dessen Art das Manifest nicht mehr nennt, erscheint nicht mehr.
 *
 * **Text:** der Name der Ereignisart, dazu `daten.titel`, wenn es einen gibt (der einzige Freitext, `titelGueltig`). Er bleibt
 * Text: die Vorlagen maskieren ihn, nichts darin wird verlinkt. Kanäle und Push nennen ihn nie (E8: keine Fachdaten nach außen).
 * Beim Modul-Update eines Pakets nennen Glocke, Push und Kanäle Kennung und Version (`ereignisTitel`), sonst keinen Freitext.
 */
import { sichtbareModulKennungen } from '../auth/eigene-rollen.js';
import type { Zugang } from '../auth/berechtigung.js';
import type { Abfrager } from '../auth/protokoll.js';
import { KERN_KENNUNG, KERN_MANIFEST } from '../module/manifest/kern.js';
import { ereignisArten, registryLesen, type RegistryStand } from '../module/manifest/registry.js';
import { angemeldetMitFaktor } from '../module/sichtbarkeit.js';
import { TITEL_FELD, type EreignisDaten } from './ausloesen.js';
import { ereignisTitel, glockenRechtZiel } from './kern-ereignisse.js';
import { modulEreignisFuerKonto } from './regeln.js';
import { modulGlockenEreignisseLesen, type GespeichertesEreignis } from './speicher.js';

/** So viele Tage bleibt ein Modul-Ereignis in der Glocke. */
export const GLOCKE_MODUL_TAGE = 7;

const TAG_MS = 24 * 60 * 60 * 1000;

export interface ModulGlockenEintrag {
  readonly ereignis: GespeichertesEreignis;
  /** Die Kennung des Moduls; `undefined` bei einem Ereignis des Kerns. */
  readonly modul: string | undefined;
  /** Der Name des Moduls aus dem Manifest, beim Kern der seiner Gruppe. */
  readonly herkunft: string;
  /** Name der Ereignisart, mit Titel; unmaskiert (die Vorlage maskiert). */
  readonly titel: string;
  /** Schwere `stoerung`. */
  readonly rot: boolean;
  /** Die Seite des Moduls, beim Kern die aus `glockenRechtZiel`. */
  readonly href: string;
}

/** „Neue Idee: Dark Mode", ohne Titel nur „Neue Idee". */
export function modulEreignisText(name: string, daten: EreignisDaten): string {
  const titel = daten[TITEL_FELD];
  return typeof titel === 'string' && titel.length > 0 ? `${name}: ${titel}` : name;
}

/** Woher die Glocke die Registry nimmt: auf einer Seite die eine der Anfrage (`registryJeAnfrage`), sonst frisch gelesen. */
export type RegistryQuelle = () => Promise<RegistryStand>;

/** Liest die Registry höchstens einmal, egal wie oft gefragt wird (etwa Posteingang und gelesene Einträge derselben Anfrage). */
export function registryEinmal(db: Abfrager): RegistryQuelle {
  let stand: Promise<RegistryStand> | undefined;
  return () => (stand ??= registryLesen(db));
}

/**
 * Die Modul-Ereignisse der Glocke dieses Zugangs, neueste zuerst, aus höchstens `hoechstens` Kandidaten. Ohne Sitzung samt zweitem
 * Faktor leer. Die Registry kommt aus `registry` (ohne Angabe frisch gelesen) und wird nur gefragt, wenn es Kandidaten gibt.
 */
export async function modulGlockeLesen(db: Abfrager, zugang: Zugang, jetzt: Date, hoechstens: number, registry: RegistryQuelle = registryEinmal(db)): Promise<ModulGlockenEintrag[]> {
  const benutzerId = zugang.benutzerId;
  if (!angemeldetMitFaktor(zugang) || benutzerId === undefined) {
    return [];
  }
  const kandidaten = await modulGlockenEreignisseLesen(db, benutzerId, new Date(jetzt.getTime() - GLOCKE_MODUL_TAGE * TAG_MS), hoechstens);
  if (kandidaten.length === 0) {
    return [];
  }
  const stand = await registry();
  const katalog = ereignisArten(stand);
  const sichtbar = sichtbareModulKennungen(stand, zugang);
  return kandidaten.flatMap((ereignis): ModulGlockenEintrag[] => {
    const art = katalog.find((kandidat) => kandidat.schluessel === ereignis.schluessel);
    if (art === undefined || !modulEreignisFuerKonto(art, zugang, sichtbar, ereignis.betrifft)) {
      return [];
    }
    const modul = art.modul === KERN_KENNUNG ? undefined : art.modul;
    const herkunft = modul === undefined ? KERN_MANIFEST.gruppe.name : (stand.module.find((kandidat) => kandidat.kennung === modul)?.manifest.name ?? modul);
    const href = modul === undefined ? glockenRechtZiel(art.schluessel, ereignis.daten) : `/module/${encodeURIComponent(modul)}`;
    return href === undefined ? [] : [{ ereignis, modul, herkunft, titel: modulEreignisText(ereignisTitel(art.schluessel, ereignis.daten, art.name), ereignis.daten), rot: art.schwere === 'stoerung', href }];
  });
}
