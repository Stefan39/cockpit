/**
 * Aufträge zwischen Modulen (COPI-260) ohne Datenbank: der Abschnitt `auftraege` im Block, `recht` mit und ohne Manifest,
 * `bietet` im Manifest und der Inhalt, der aus einer Zeile entsteht.
 */
import { describe, expect, it } from 'vitest';
import { auftragInhalt, AUFTRAG_BESCHREIBUNG_HOECHSTENS, AUFTRAG_TITEL_HOECHSTENS } from '../src/module/auftrag.js';
import { beauftragenErlaubt, blockOhneManifestPruefen, blockRechte, modulBlockPruefen } from '../src/module/block.js';
import { manifestPruefen } from '../src/module/manifest/schema.js';
import { AUFTRAG_RECHT, TICKET_AUFTRAG, wissenManifest, zielManifest } from './auftrag-hilfen.js';

const ANSICHT = wissenManifest().ansicht as Record<string, unknown>;

function grund(aenderung: Record<string, unknown>): string {
  const ergebnis = modulBlockPruefen({ ...ANSICHT, ...aenderung });
  return ergebnis.ok ? '' : ergebnis.grund;
}

const mit = (auftrag: Record<string, unknown>): string => grund({ auftraege: [{ ...TICKET_AUFTRAG, ...auftrag }] });

describe('Abschnitt auftraege im Block', () => {
  it('nimmt einen vollständigen Auftrag mit dem Eingriff an', () => {
    const ergebnis = modulBlockPruefen(ANSICHT);

    expect(ergebnis).toMatchObject({ ok: true, block: { auftraege: [TICKET_AUFTRAG] } });
    expect(ergebnis.ok && beauftragenErlaubt(ergebnis.block)).toBe(true);
  });

  it('verlangt Eingriff und Abschnitt zusammen', () => {
    expect(grund({ auftraege: undefined })).toContain('auftraege: fehlt: der Eingriff „beauftragen" braucht den Abschnitt auftraege.');
    expect(grund({ eingriffe: [] })).toContain('auftraege: nur zusammen mit dem Eingriff „beauftragen".');
  });

  it('gibt es nur bei Liste+Detail', () => {
    expect(grund({ ansicht: 'kennzahlen', spalten: [{ name: 'wert', label: 'Wert' }] })).toContain('auftraege: nur für den Ansichtstyp „liste-detail" möglich.');
  });

  it('erlaubt 1 bis 3 Aufträge, jede Kennung einmal', () => {
    const viele = (anzahl: number) => Array.from({ length: anzahl }, (_, i) => ({ ...TICKET_AUFTRAG, kennung: `auftrag-${String(i)}` }));

    expect(grund({ auftraege: viele(3) })).toBe('');
    expect(grund({ auftraege: viele(4) })).toContain('auftraege');
    expect(grund({ auftraege: [] })).toContain('auftraege');
    expect(grund({ auftraege: [TICKET_AUFTRAG, TICKET_AUFTRAG] })).toContain('Die Kennung „ticket" ist mehrfach vergeben.');
  });

  it.each(['tickets', 'tickets.', '.anlegen', 'tickets.anlegen.mehr', 'Tickets.anlegen'])('weist das Ziel „%s" ab', (an) => {
    expect(mit({ an })).toContain('auftraege.0.an');
  });

  it.each([
    ['ohne Domains', { domains: [] }, 'auftraege.0.domains'],
    ['mit einer URL als Domain', { domains: ['https://tickets.example.org'] }, 'auftraege.0.domains.0'],
    ['ohne Werte in wenn', { wenn: { spalte: 'stand', werte: [] } }, 'auftraege.0.wenn.werte'],
    ['mit unbekanntem Feld', { farbe: 'rot' }, 'auftraege.0.farbe: unbekanntes Feld'],
  ])('weist einen Auftrag %s ab', (_name, aenderung, erwartet) => {
    expect(mit(aenderung)).toContain(erwartet);
  });

  it('nimmt nur deklarierte Spalten oder die Pflichtspalten titel und status', () => {
    const ohneTitel = { spalten: (ANSICHT.spalten as { name: string }[]).filter((spalte) => spalte.name !== 'titel') };

    expect(grund(ohneTitel)).toBe('');
    expect(mit({ wenn: { spalte: 'status', werte: ['gelb'] } })).toBe('');
    expect(mit({ titel: 'gibtsnicht' })).toContain('auftraege.0.titel: Die Spalte „gibtsnicht" ist nicht in spalten deklariert.');
    expect(mit({ beschreibung: 'gibtsnicht' })).toContain('auftraege.0.beschreibung: Die Spalte „gibtsnicht"');
    expect(mit({ wenn: { spalte: 'id', werte: ['1'] } })).toContain('auftraege.0.wenn.spalte: Die Spalte „id"');
  });

  it.each(['status', 'spalte-deklariert'])('nimmt bei wenn.spalte status nur Farbwerte (%s)', (fall) => {
    const spalten = [...(ANSICHT.spalten as object[]), ...(fall === 'status' ? [] : [{ name: 'status', label: 'Zustand' }])];

    expect(grund({ spalten, auftraege: [{ ...TICKET_AUFTRAG, wenn: { spalte: 'status', werte: ['rot', 'gelb', 'gruen'] } }] })).toBe('');
    expect(grund({ spalten, auftraege: [{ ...TICKET_AUFTRAG, wenn: { spalte: 'status', werte: ['gelb', 'Geplant'] } }] })).toContain(
      'auftraege.0.wenn.werte: Die Spalte „status" trägt nur „rot", „gelb" oder „gruen", nicht „Geplant"; für eigene Werte eine eigene Textspalte nehmen.',
    );
  });

  it('erlaubt einen Langtext nur als Beschreibung und sonst nur Textspalten', () => {
    expect(mit({ titel: 'text' })).toContain('auftraege.0.titel: Die Spalte „text" ist keine Textspalte (Format „langtext").');
    expect(mit({ wenn: { spalte: 'text', werte: ['a'] } })).toContain('auftraege.0.wenn.spalte: Die Spalte „text" ist keine Textspalte');
    expect(grund({ spalten: [...(ANSICHT.spalten as object[]), { name: 'summe', label: 'Summe', format: 'zahl' }], auftraege: [{ ...TICKET_AUFTRAG, beschreibung: 'summe' }] })).toContain(
      'auftraege.0.beschreibung: Die Spalte „summe" ist keine Textspalte (Format „zahl").',
    );
  });
});

describe('auftraege[].recht', () => {
  it('trägt sich in blockRechte ein und ist ohne Manifest verboten', () => {
    const ergebnis = modulBlockPruefen(wissenManifest({ recht: AUFTRAG_RECHT }).ansicht);
    if (!ergebnis.ok) {
      throw new Error(ergebnis.grund);
    }

    expect(blockRechte(ergebnis.block)).toEqual([{ pfad: ['auftraege', 0, 'recht'], recht: AUFTRAG_RECHT }]);
    expect(blockOhneManifestPruefen(ergebnis.block)).toBe(
      'Modul-Block ungültig: auftraege.0.recht: nur mit Modul-Manifest möglich, denn das Recht muss dort unter rechte deklariert sein.',
    );
  });

  it('muss im Manifest unter rechte deklariert sein', () => {
    expect(manifestPruefen(wissenManifest({ recht: AUFTRAG_RECHT })).ok).toBe(true);
    expect(manifestPruefen(wissenManifest({ recht: 'anderes' }))).toEqual({
      ok: false,
      grund: expect.stringContaining('ansicht.auftraege.0.recht: Das Modulrecht „anderes“ ist nicht in rechte deklariert.') as string,
    });
  });
});

describe('bietet im Manifest', () => {
  const bietet = (liste: unknown) => {
    const ergebnis = manifestPruefen({ ...zielManifest(), bietet: liste });
    return ergebnis.ok ? '' : ergebnis.grund;
  };
  const viele = (anzahl: number) => Array.from({ length: anzahl }, (_, i) => ({ kennung: `f-${String(i)}`, name: 'Fähigkeit' }));

  it('ist freiwillig und nimmt bis zu 10 Fähigkeiten', () => {
    expect(bietet(undefined)).toBe('');
    expect(bietet(viele(10))).toBe('');
    expect(bietet(viele(11))).toContain('bietet');
  });

  it('weist ungültige und doppelte Kennungen und unbekannte Felder ab', () => {
    expect(bietet([{ kennung: 'Anlegen', name: 'A' }])).toContain('bietet.0.kennung');
    expect(bietet([{ kennung: 'a.b', name: 'A' }])).toContain('bietet.0.kennung');
    expect(bietet([{ kennung: 'a', name: 'A' }, { kennung: 'a', name: 'B' }])).toContain('bietet.1.kennung: Die Kennung „a“ kommt mehrfach vor.');
    expect(bietet([{ kennung: 'a', name: 'A', recht: 'x' }])).toContain('bietet.0.recht: unbekanntes Feld');
  });
});

describe('auftragInhalt', () => {
  it('nimmt Titel und Beschreibung, eine leere oder fehlende Beschreibung wird null', () => {
    expect(auftragInhalt(' Idee ', ' Text\nZeile 2 ')).toEqual({ titel: 'Idee', beschreibung: 'Text\nZeile 2' });
    expect(auftragInhalt('Idee', '  \n ')).toEqual({ titel: 'Idee', beschreibung: null });
    expect(auftragInhalt('Idee', null)).toEqual({ titel: 'Idee', beschreibung: null });
  });

  it('kürzt nach Zeichen, ohne ein Zeichen zu zerteilen', () => {
    const inhalt = auftragInhalt('😀'.repeat(AUFTRAG_TITEL_HOECHSTENS + 1), 'ä'.repeat(AUFTRAG_BESCHREIBUNG_HOECHSTENS + 1));

    expect(inhalt).toEqual({ titel: '😀'.repeat(200), beschreibung: 'ä'.repeat(10_000) });
  });

  it('macht den Titel einzeilig und entfernt unsichtbare Zeichen, bevor er kürzt', () => {
    expect(auftragInhalt('Erste\r\nZweite\tDritte\u2028Vierte', null)?.titel).toBe('Erste Zweite Dritte Vierte');
    expect(auftragInhalt('Rech\u202Enung\u200B\u0000', 'a\u202Eb')).toEqual({ titel: 'Rechnung', beschreibung: 'ab' });
    expect(auftragInhalt('\u202E\u200B', 'Text')).toBeUndefined();
    expect(auftragInhalt(`\u200B${'a'.repeat(AUFTRAG_TITEL_HOECHSTENS)}`, null)?.titel).toBe('a'.repeat(AUFTRAG_TITEL_HOECHSTENS));
  });

  it('ohne Titel gibt es keinen Auftrag', () => {
    expect(auftragInhalt('  ', 'Text')).toBeUndefined();
    expect(auftragInhalt(null, 'Text')).toBeUndefined();
  });
});
