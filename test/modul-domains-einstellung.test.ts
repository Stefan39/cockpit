/**
 * Erlaubte Link-Domains als Einstellung (COPI-261): `domains_aus` an Link-Spalten und Aufträgen. Der Teil mit Datenbank läuft nur
 * mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { modulDetailAnsicht } from '../src/module/ansicht.js';
import { auftragAnlegen, auftragMoeglich } from '../src/module/auftrag.js';
import { blockOhneManifestPruefen, domainListe, domainsEinsetzen, modulBlockPruefen, type AufgeloesterBlock, type ModulBlock } from '../src/module/block.js';
import { einstellungenSpeichern, einstellungenStand } from '../src/module/einstellungen-speicher.js';
import type { EinstellungAnsicht } from '../src/module/einstellungen.js';
import { manifestPruefen } from '../src/module/manifest/schema.js';
import { aktiveModule, modulPruefen, type AktivesModul } from '../src/module/modul-speicher.js';
import { deaktivieren, einspielen, quelleAbbauen, quelleAnlegen, wissenManifest, zielManifest } from './auftrag-hilfen.js';
import { feldAnsicht } from '../src/server/routes/modul-einrichten-ansicht.js';
import { testDatenbankUrl } from './testdatenbank.js';

const TICKETSYSTEM = { kennung: 'ticketsystem', label: 'Ticketsystem', typ: 'text', standard: 'atlassian.net' };
const KONTO = 'domains-einstellung-konto';

/** Das Modul `wissen`, Link-Spalte und Auftrag aus der Einstellung. */
function manifest(einstellung: object = TICKETSYSTEM, ueber: { spalte?: object; auftrag?: object } = {}): Record<string, unknown> {
  const daten = wissenManifest({ domains: undefined, domains_aus: 'ticketsystem', ...ueber.auftrag });
  const ansicht = daten.ansicht as { spalten: object[] };
  ansicht.spalten.push({ name: 'url', label: 'Adresse', format: 'link', domains_aus: 'ticketsystem', ...ueber.spalte });
  return JSON.parse(JSON.stringify({ ...daten, einstellungen: [einstellung] })) as Record<string, unknown>;
}

const grund = (daten: unknown): string => {
  const ergebnis = manifestPruefen(daten);
  return ergebnis.ok ? '' : ergebnis.grund;
};

const block = (): ModulBlock => {
  const ergebnis = manifestPruefen(manifest());
  if (!ergebnis.ok || ergebnis.manifest.ansicht === undefined) {
    throw new Error('Manifest ungültig');
  }
  return ergebnis.manifest.ansicht;
};

const ansicht = (wert?: string): EinstellungAnsicht[] => [
  { feld: { kennung: 'ticketsystem', label: 'Ticketsystem', typ: 'text' }, herkunft: wert === undefined ? 'fehlt' : 'gesetzt', ...(wert === undefined ? {} : { wert }) },
];

/** Die Zeile, wie die Detailseite sie zeigt: Link oder Text. */
function adresse(modulBlock: AufgeloesterBlock, url: string): 'link' | 'text' {
  const felder = modulDetailAnsicht(modulBlock.spalten, { werte: { titel: 'T', status: 'gelb', url } }, new Date());
  return felder.find((feld) => feld.label === 'Adresse')?.art === 'link' ? 'link' : 'text';
}

describe('Hilfe am Feld einer Domain-Liste', () => {
  const OHNE = 'Ohne eingetragene Domains';
  const hilfe = (wert: string | undefined, herkunft: 'fehlt' | 'standard'): string =>
    feldAnsicht({ feld: { kennung: 'ticketsystem', label: 'Ticketsystem', typ: 'text' }, domains: true, herkunft, ...(wert === undefined ? {} : { wert }) }).hilfe;

  it('nennt die Folge fehlender Domains nur, wenn keine gelten', () => {
    expect(hilfe(undefined, 'fehlt')).toContain(OHNE);
    expect(hilfe('atlassian.net', 'standard')).not.toContain(OHNE);
  });
});

describe('domains_aus im Manifest', () => {
  it('nimmt eine Text-Einstellung an, mit und ohne Standard', () => {
    expect(grund(manifest())).toBe('');
    expect(grund(manifest({ kennung: 'ticketsystem', label: 'Ticketsystem', typ: 'text' }))).toBe('');
  });

  it('lehnt eine fehlende Einstellung ab', () => {
    const text = grund(manifest({ ...TICKETSYSTEM, kennung: 'anderes' }));

    expect(text).toContain('ansicht.auftraege.0.domains_aus');
    expect(text).toContain('ansicht.spalten.3.domains_aus');
  });

  it('lehnt eine Einstellung ab, die nicht text ist', () => {
    expect(grund(manifest({ kennung: 'ticketsystem', label: 'Ticketsystem', typ: 'url' }))).toContain('text');
  });

  it.each([{ spalte: { domains: ['a.example'] } }, { auftrag: { domains: ['a.example'] } }])('lehnt domains und domains_aus zugleich ab (%o)', (ueber) => {
    expect(grund(manifest(TICKETSYSTEM, ueber))).toContain('nicht beides');
  });

  it('lehnt einen Auftrag und eine Link-Spalte ohne beides ab', () => {
    expect(grund(manifest(TICKETSYSTEM, { spalte: { domains_aus: undefined } }))).toContain('spalten.3.domains');
    expect(grund(manifest(TICKETSYSTEM, { auftrag: { domains_aus: undefined } }))).toContain('auftraege.0.domains');
  });

  it('lehnt domains_aus außerhalb eines Links ab', () => {
    expect(grund(manifest(TICKETSYSTEM, { spalte: { format: 'text' } }))).toContain('nur beim Format „link"');
  });

  it.each(['https://atlassian.net', '*.atlassian.net', 'atlassian.net, ', 7])('lehnt den Standard „%s“ ab', (standard) => {
    expect(grund(manifest({ ...TICKETSYSTEM, standard }))).toContain('durch Komma getrennt');
  });

  it('lehnt domains_aus in einem Block ohne Manifest ab', () => {
    const allein = block();

    expect(modulBlockPruefen(allein).ok).toBe(true);
    // Ohne `recht`, sonst griffe schon die Regel der Rechte.
    expect(blockOhneManifestPruefen(allein)).toContain('spalten.3.domains_aus: nur mit Modul-Manifest');
    const geprueft = modulPruefen({ rohtext: JSON.stringify({ cockpit: allein }) });
    expect(geprueft.ok ? '' : geprueft.grund).toContain('nur mit Modul-Manifest');
  });
});

describe('domainListe', () => {
  it('trennt am Komma und schreibt klein', () => {
    expect(domainListe('Jira.Firma.example, atlassian.net')).toEqual(['jira.firma.example', 'atlassian.net']);
  });

  it.each(['', 'https://atlassian.net', 'atlassian.net/x', '*.atlassian.net', 'a b.net', 'atlassian.net atlassian.com', 'atlassian.net,', 'localhost', 'atlassian.net:443', 5, undefined])(
    'nimmt „%s“ nicht',
    (wert) => {
      expect(domainListe(wert)).toBeUndefined();
    },
  );
});

describe('domainListe: Grenzen', () => {
  const liste = (anzahl: number): string => Array.from({ length: anzahl }, (_wert, stelle) => `d${String(stelle)}.example`).join(',');

  it('nimmt 20 Domains, 21 nicht', () => {
    expect(domainListe(liste(20))).toHaveLength(20);
    expect(domainListe(liste(21))).toBeUndefined();
  });

  it('nimmt Umlaute nur in der Punycode-Form', () => {
    expect(domainListe('xn--mller-kva.example')).toEqual(['xn--mller-kva.example']);
    expect(domainListe('müller.example')).toBeUndefined();
  });
});

describe('domainsEinsetzen', () => {
  it('ist Voraussetzung: ein Block mit domains_aus passt nicht, wo ein aufgelöster gebraucht wird (Typprüfung)', () => {
    const braucht = (aufgeloest: AufgeloesterBlock): string => aufgeloest.kennung;

    // @ts-expect-error -- `ModulBlock` kann noch `domains_aus` tragen.
    expect(braucht(block())).toBe('wissen');
  });

  it('verlinkt nur die eingetragene Domain samt Subdomains', () => {
    const eingesetzt = domainsEinsetzen(block(), ansicht('jira.firma.example'));

    expect(adresse(eingesetzt, 'https://jira.firma.example/x')).toBe('link');
    expect(adresse(eingesetzt, 'https://firma.example/x')).toBe('text');
    expect(JSON.stringify(eingesetzt)).not.toContain('domains_aus');
    expect(eingesetzt.auftraege?.[0]?.domains).toEqual(['jira.firma.example']);
  });

  it('nimmt mehrere Domains', () => {
    const eingesetzt = domainsEinsetzen(block(), ansicht('a.example, b.example'));

    expect([adresse(eingesetzt, 'https://a.example/x'), adresse(eingesetzt, 'https://b.example/x')]).toEqual(['link', 'link']);
  });

  it('lässt ohne Wert die Adresse als Text und bietet keinen Auftrag an', () => {
    const eingesetzt = domainsEinsetzen(block(), ansicht());
    const auftrag = eingesetzt.auftraege?.[0];

    expect(adresse(eingesetzt, 'https://atlassian.net/x')).toBe('text');
    expect(auftrag?.domains).toEqual([]);
    expect(JSON.stringify(eingesetzt)).not.toContain('domains_aus');
    const ziel = { kennung: 'tickets', manifest: { bietet: [{ kennung: 'anlegen', name: 'x' }] } } as unknown as AktivesModul;
    expect(auftrag !== undefined && auftragMoeglich(auftrag, [ziel])).toBe(false);
  });

  it('lässt feste domains, wie sie sind', () => {
    const fest = domainsEinsetzen({ ...block(), auftraege: undefined, spalten: [{ name: 'url', label: 'Adresse', format: 'link', domains: ['fest.example'] }] }, []);

    expect(fest.spalten[0]?.domains).toEqual(['fest.example']);
  });
});

describe.skipIf(!testDatenbankUrl)('domains_aus (echte Datenbank)', () => {
  let pool: pg.Pool;

  async function speichern(wert: string | null): Promise<void> {
    const gespeichert = await einstellungenSpeichern(pool, {
      modul: 'wissen',
      konto: KONTO,
      stand: await einstellungenStand(pool, 'wissen'),
      aenderungen: [{ einstellung: 'ticketsystem', wert }],
    });
    expect(gespeichert).toBe(true);
  }

  async function wissen(): Promise<AktivesModul> {
    const modul = (await aktiveModule(pool)).find((eintrag) => eintrag.kennung === 'wissen');
    if (modul === undefined) {
      throw new Error('wissen fehlt');
    }
    return modul;
  }

  const auftragDomains = async (): Promise<string[] | undefined> => (await wissen()).block.auftraege?.[0]?.domains;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await quelleAnlegen(pool);
    await pool.query(`
      ALTER TABLE cockpit.auftrag_test_quelle ADD url text;
      CREATE OR REPLACE VIEW cockpit.v_modul_test_auftrag AS SELECT id, titel, status, aktualisiert_am, stand, text, url FROM cockpit.auftrag_test_quelle;
    `);
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Domains Test', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`,
      [KONTO, `${KONTO}@example.org`],
    );
  });

  afterAll(async () => {
    await pool.query('DELETE FROM cockpit.auftrag');
    await pool.query('DELETE FROM cockpit.modul_einstellung');
    await pool.query(`DELETE FROM cockpit.modul WHERE kennung IN ('wissen', 'tickets')`);
    await quelleAbbauen(pool);
    await pool.query('DELETE FROM cockpit."user" WHERE id = $1', [KONTO]);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM cockpit.auftrag');
    await pool.query('DELETE FROM cockpit.modul_einstellung');
    await deaktivieren(pool, 'wissen');
    await einspielen(pool, manifest());
    await einspielen(pool, zielManifest());
  });

  it('gibt den Standard, dann den gespeicherten Wert, und das Manifest bleibt, wie es ist', async () => {
    expect(await auftragDomains()).toEqual(['atlassian.net']);

    await speichern('jira.firma.example, firma.example');

    const modul = await wissen();
    expect(modul.block.spalten.at(-1)?.domains).toEqual(['jira.firma.example', 'firma.example']);
    expect(modul.manifest?.ansicht?.spalten.at(-1)?.domains_aus).toBe('ticketsystem');
  });

  it('zählt einen gespeicherten Wert, der keine Liste ist, als nicht gesetzt', async () => {
    await speichern('https://firma.example');

    expect(await auftragDomains()).toEqual(['atlassian.net']);
  });

  it('lässt ohne Standard und ohne Wert die Listen leer', async () => {
    await einspielen(pool, manifest({ kennung: 'ticketsystem', label: 'Ticketsystem', typ: 'text' }));

    const modul = await wissen();

    expect([modul.block.spalten.at(-1)?.domains, modul.block.auftraege?.[0]?.domains]).toEqual([[], []]);
    expect(JSON.stringify(modul.block)).not.toContain('domains_aus');
  });

  it('lässt einem gestellten Auftrag seine Domains', async () => {
    const auftrag = (await wissen()).block.auftraege?.[0];
    if (auftrag === undefined) {
      throw new Error('Auftrag fehlt');
    }
    await auftragAnlegen(pool, { modul: 'wissen', vorgangId: '1' }, auftrag, { titel: 'T', beschreibung: null }, KONTO);

    await speichern('firma.example');

    expect((await pool.query<{ domains: string[] }>('SELECT domains FROM cockpit.auftrag')).rows).toEqual([{ domains: ['atlassian.net'] }]);
  });
});
