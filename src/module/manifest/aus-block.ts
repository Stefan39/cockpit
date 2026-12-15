/**
 * Bestandsblöcke als Manifest (COPI-258): jeder `cockpit:`-Block, den das Cockpit schon kennt, lässt sich als
 * `ModulManifest` lesen — mit festen Abbildungsregeln und ohne den Block zu ändern. So hat der Kern später nur eine
 * Form, die er auswertet (Menü, Widgets, Ereignisse), egal ob ein Modul als Block oder als Manifest kam.
 *
 * Reine Funktion ohne Datenbank: Was der Block nicht kennt (Lizenz, Herausgeber, Rechte, Einstellungen), ist leer
 * oder „unbekannt“.
 */
import type { ModulBlock } from '../block.js';
import type { ModulManifest } from './schema.js';

/** Die Version, die jedes Modul aus einem Bestandsblock trägt (der Block kennt keine). */
export const BESTAND_VERSION = '0.0.0';

const UNBEKANNT = 'unbekannt';

/** Höchstlänge des Agentennamens im Manifest; die Kennung im Block darf länger sein. */
const AGENT_NAME_HOECHSTENS = 40;

/** Bildet einen Bestandsblock auf ein Manifest ab; der Block selbst wird als `ansicht` unverändert übernommen. */
export function manifestAusBlock(block: ModulBlock): ModulManifest {
  const betrieb = block.art === 'betrieb';
  const widgets: ModulManifest['widgets'] =
    block.uebersicht === undefined
      ? []
      : [{ kennung: 'uebersicht', titel: block.menuename, groessen: { min: '1x1', standard: '2x1' }, quelle: { view: block.view } }];
  const ereignisse: ModulManifest['ereignisse'] = block.posteingang === undefined ? [] : [{ kennung: 'neu', name: 'Neuer Eintrag', schwere: 'info' }];
  const agenten: ModulManifest['agenten'] =
    block.agent === undefined ? [] : [{ kennung: block.agent, name: block.agent.slice(0, AGENT_NAME_HOECHSTENS), zweck: 'aus dem Bestandsblock' }];
  return {
    manifest: 1,
    kennung: block.kennung,
    name: block.menuename,
    version: BESTAND_VERSION,
    lizenz: UNBEKANNT,
    herausgeber: UNBEKANNT,
    kern: '>=1.0.0',
    art: block.art ?? 'fach',
    gruppe: betrieb ? { kennung: 'betrieb', name: 'Betrieb' } : { kennung: 'module', name: 'Module' },
    menue: [{ kennung: 'start', text: block.menuename, pfad: `/module/${block.kennung}`, badge: block.posteingang !== undefined }],
    widgets,
    einstellungen: [],
    rechte: [],
    agenten,
    ereignisse,
    ansicht: block,
  };
}
