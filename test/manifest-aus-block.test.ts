/**
 * Bestandsblöcke als Manifest (COPI-258, `src/module/manifest/aus-block.ts`) und das Kern-Manifest (`kern.ts`):
 * ohne Datenbank, die Beispiele aus `docs/beispiele/` als Eingabe.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { modulBlockAusText, type ModulBlock } from '../src/module/block.js';
import { BESTAND_VERSION, manifestAusBlock } from '../src/module/manifest/aus-block.js';
import { KERN_MANIFEST } from '../src/module/manifest/kern.js';
import { manifestPruefen } from '../src/module/manifest/schema.js';

const BEISPIELE = join(import.meta.dirname, '..', 'docs', 'beispiele');
const KENNUNG = /^[a-z0-9][a-z0-9-]{0,62}$/;

function beispielBloecke(): ModulBlock[] {
  const bloecke: ModulBlock[] = [];
  for (const datei of readdirSync(BEISPIELE).filter((name) => name.endsWith('.yaml'))) {
    const ergebnis = modulBlockAusText(readFileSync(join(BEISPIELE, datei), 'utf8'));
    if (ergebnis.ok) {
      bloecke.push(ergebnis.block);
    }
  }
  return bloecke;
}

function basisBlock(zusatz: Record<string, unknown> = {}): ModulBlock {
  const ergebnis = modulBlockAusText(
    JSON.stringify({
      cockpit: {
        kennung: 'beispiel',
        menuename: 'Beispiel',
        ansicht: 'liste-detail',
        view: 'v_modul_beispiel',
        spalten: [
          { name: 'id', label: 'Nr.', format: 'text' },
          { name: 'titel', label: 'Titel', format: 'text' },
          { name: 'anriss', label: 'Anriss', format: 'text' },
          { name: 'zeit', label: 'Zeit', format: 'zeitpunkt' },
        ],
        rollen: ['betreuer'],
        eingriffe: [],
        ...zusatz,
      },
    }),
  );
  if (!ergebnis.ok) {
    throw new Error(ergebnis.grund);
  }
  return ergebnis.block;
}

describe('manifestAusBlock', () => {
  it('jedes Beispiel aus docs/beispiele ergibt ein gültiges Manifest', () => {
    const bloecke = beispielBloecke();
    expect(bloecke.length).toBeGreaterThan(0);
    for (const block of bloecke) {
      const ergebnis = manifestPruefen(manifestAusBlock(block));
      expect(ergebnis, block.kennung).toMatchObject({ ok: true });
    }
  });

  it('nimmt ein Manifest mit Kennzahlen-Block samt Quoten und verborgener Spalte an', () => {
    const block = basisBlock({
      ansicht: 'kennzahlen',
      spalten: [
        { name: 'wert', label: 'Werbeausgaben', format: 'euro' },
        { name: 'leads', label: 'Leads' },
        { name: 'leads_kennung', label: 'Leads mit Kennung', verborgen: true },
      ],
      quoten: [{ name: 'kosten_lead', label: 'Kosten pro Lead', zaehler: 'wert', nenner: 'leads_kennung', format: 'euro' }],
    });

    expect(block.quoten).toHaveLength(1);
    expect(manifestPruefen(manifestAusBlock(block))).toMatchObject({ ok: true });
  });

  it('übernimmt die Stammdaten des Bestands', () => {
    const block = basisBlock();
    expect(manifestAusBlock(block)).toMatchObject({
      manifest: 1,
      kennung: 'beispiel',
      name: 'Beispiel',
      version: BESTAND_VERSION,
      lizenz: 'unbekannt',
      herausgeber: 'unbekannt',
      kern: '>=1.0.0',
      art: 'fach',
      ansicht: block,
      rechte: [],
      einstellungen: [],
      agenten: [],
      menue: [{ kennung: 'start', text: 'Beispiel', pfad: '/module/beispiel', badge: false }],
    });
  });

  it('art betrieb landet in Gruppe betrieb, fach in Gruppe module', () => {
    expect(manifestAusBlock(basisBlock({ art: 'betrieb' })).gruppe).toEqual({ kennung: 'betrieb', name: 'Betrieb' });
    expect(manifestAusBlock(basisBlock({ art: 'betrieb' })).art).toBe('betrieb');
    expect(manifestAusBlock(basisBlock()).gruppe).toEqual({ kennung: 'module', name: 'Module' });
  });

  it('Widget nur mit uebersicht', () => {
    expect(manifestAusBlock(basisBlock()).widgets).toEqual([]);
    const mit = manifestAusBlock(basisBlock({ uebersicht: { kurztext: 'anriss' } }));
    expect(mit.widgets).toEqual([
      { kennung: 'uebersicht', titel: 'Beispiel', groessen: { min: '1x1', standard: '2x1' }, quelle: { view: 'v_modul_beispiel' } },
    ]);
  });

  it('Ereignis und Badge nur mit posteingang', () => {
    const ohne = manifestAusBlock(basisBlock());
    expect(ohne.ereignisse).toEqual([]);
    expect(ohne.menue[0]?.badge).toBe(false);
    const mit = manifestAusBlock(basisBlock({ posteingang: { anriss: 'anriss', zeit: 'zeit' } }));
    expect(mit.ereignisse).toEqual([{ kennung: 'neu', name: 'Neuer Eintrag', schwere: 'info' }]);
    expect(mit.menue[0]?.badge).toBe(true);
  });

  it('übernimmt den Agenten, kürzt den Namen auf 40 Zeichen', () => {
    expect(manifestAusBlock(basisBlock({ agent: 'mein-agent' })).agenten).toEqual([
      { kennung: 'mein-agent', name: 'mein-agent', zweck: 'aus dem Bestandsblock' },
    ]);
    const lang = 'a'.repeat(63);
    const manifest = manifestAusBlock(basisBlock({ agent: lang }));
    expect(manifest.agenten[0]?.kennung).toBe(lang);
    expect(manifest.agenten[0]?.name).toBe('a'.repeat(40));
    expect(manifestPruefen(manifest)).toMatchObject({ ok: true });
  });
});

describe('KERN_MANIFEST', () => {
  it('Widget- und Ereignis-Kennungen sind eindeutig und gültig', () => {
    for (const liste of [KERN_MANIFEST.widgets, KERN_MANIFEST.ereignisse]) {
      const kennungen = liste.map((eintrag) => eintrag.kennung);
      expect(new Set(kennungen).size).toBe(kennungen.length);
      for (const kennung of kennungen) {
        expect(kennung).toMatch(KENNUNG);
      }
    }
    expect(KERN_MANIFEST.gruppe.kennung).toBe('betrieb');
  });
});
