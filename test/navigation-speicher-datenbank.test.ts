/**
 * Navigation: Einstellungen (Migration 0062) und der Dekorator `zugangLesenMitNavigation` gegen eine echte PostgreSQL
 * (COPI-259). Läuft nur mit `TEST_DATABASE_URL`.
 */
import type { FastifyRequest } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { modulBlockAusText } from '../src/module/block.js';
import { manifestAusBlock } from '../src/module/manifest/aus-block.js';
import { pruefsummeBerechnen } from '../src/module/modul-speicher.js';
import { navEinstellungenLesen, navGruppeSetzen, navModulGruppeSetzen } from '../src/module/manifest/navigation-speicher.js';
import { buildApp } from '../src/server/app.js';
import { navigationFuerZugang } from '../src/server/navigation.js';
import { zugangLesenMitNavigation } from '../src/server/navigation-lesen.js';
import { betreuerDarf, wieImBetrieb } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const KONTO = 'nav-test-konto';

function blockText(kennung: string, art: string, rollen: string): string {
  return ['kennung: ' + kennung, `art: ${art}`, `menuename: "${kennung}"`, 'ansicht: liste-detail', 'view: v_modul_nav_test', 'spalten:', '  - { name: titel, label: "Titel" }', `rollen: [${rollen}]`, 'eingriffe: []', ''].join('\n');
}

describe.skipIf(!testDatenbankUrl)('Navigation (echte Datenbank)', () => {
  let pool: pg.Pool;

  const zugang = (rolle: Rolle, zusatz: Partial<Zugang> = {}): Zugang => ({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: KONTO, ...zusatz });
  const anfrage = (methode = 'GET'): FastifyRequest => ({ method: methode, url: '/', log: { warn: () => undefined } }) as unknown as FastifyRequest;
  const lesen = (z: Zugang, methode = 'GET') => zugangLesenMitNavigation(() => Promise.resolve(z), pool)(anfrage(methode));

  async function modulEinfuegen(kennung: string, art: string, rollen: string, gruppe = 'fachlich', aktiv = true): Promise<void> {
    const text = blockText(kennung, art, rollen);
    const geprueft = modulBlockAusText(text);
    if (!geprueft.ok) {
      throw new Error(geprueft.grund);
    }
    const manifest = { ...manifestAusBlock(geprueft.block), gruppe: { kennung: gruppe, name: gruppe } };
    await pool.query(
      `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit)
       VALUES ($1, 1, $2::jsonb, $3::jsonb, $4, $5, 'test', $6, CASE WHEN $6 THEN now() END)`,
      [kennung, JSON.stringify(geprueft.block), JSON.stringify(manifest), text, pruefsummeBerechnen(text), aktiv],
    );
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(
      `CREATE OR REPLACE VIEW cockpit.v_modul_nav_test AS SELECT '1'::text AS id, 'T'::text AS titel, 'offen'::text AS status, now() AS aktualisiert_am`,
    );
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Nav Test', $2, true, 'betreuer') ON CONFLICT (id) DO NOTHING`,
      [KONTO, `${KONTO}@example.org`],
    );
  });
  afterAll(async () => {
    await pool.query('DELETE FROM cockpit.nav_gruppe');
    await pool.query('DELETE FROM cockpit.nav_modul_gruppe');
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_nav_test');
    await pool.query('DELETE FROM cockpit."user" WHERE id = $1', [KONTO]);
    await pool.end();
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM cockpit.nav_gruppe');
    await pool.query('DELETE FROM cockpit.nav_modul_gruppe');
    await pool.query('DELETE FROM cockpit.modul');
  });

  describe('Einstellungen', () => {
    it('ohne Zeilen: leer', async () => {
      const e = await navEinstellungenLesen(pool);
      expect(e.gruppen).toEqual([]);
      expect(e.zuordnung.size).toBe(0);
    });

    it('die jüngste Zeile je Gruppe und je Modul gilt, ein Name lässt sich zurücknehmen', async () => {
      await navGruppeSetzen(pool, { kennung: 'lager', name: 'Alt', reihenfolge: 1, standardOffen: true, von: KONTO });
      await navGruppeSetzen(pool, { kennung: 'lager', name: 'Logistik', reihenfolge: 2, standardOffen: false, von: KONTO });
      await navGruppeSetzen(pool, { kennung: 'buero', reihenfolge: 3, standardOffen: true, von: KONTO });
      await navModulGruppeSetzen(pool, { modul: 'a', gruppe: 'eins', von: KONTO });
      await navModulGruppeSetzen(pool, { modul: 'a', gruppe: 'zwei', von: KONTO });
      const e = await navEinstellungenLesen(pool);
      expect([...e.gruppen].sort((x, y) => x.kennung.localeCompare(y.kennung))).toEqual([
        { kennung: 'buero', name: undefined, reihenfolge: 3, standardOffen: true },
        { kennung: 'lager', name: 'Logistik', reihenfolge: 2, standardOffen: false },
      ]);
      expect([...e.zuordnung]).toEqual([['a', 'zwei']]);
    });

    it('UPDATE und DELETE werden abgewiesen', async () => {
      await navGruppeSetzen(pool, { kennung: 'lager', reihenfolge: 1, standardOffen: true, von: KONTO });
      await navModulGruppeSetzen(pool, { modul: 'a', gruppe: 'eins', von: KONTO });
      await expect(pool.query(`UPDATE cockpit.nav_gruppe SET reihenfolge = 9`)).rejects.toThrow(/nav_bleibt/);
      await expect(pool.query(`UPDATE cockpit.nav_modul_gruppe SET gruppe = 'x'`)).rejects.toThrow(/nav_bleibt/);
      await expect(wieImBetrieb(pool, `DELETE FROM cockpit.nav_gruppe`)).rejects.toThrow(/nie_loeschen/);
      await expect(wieImBetrieb(pool, `DELETE FROM cockpit.nav_modul_gruppe`)).rejects.toThrow(/nie_loeschen/);
    });

    it('die Form der Kennungen und die Namenslänge prüft die Datenbank', async () => {
      await expect(navGruppeSetzen(pool, { kennung: 'Groß', reihenfolge: 1, standardOffen: true, von: KONTO })).rejects.toThrow(/nav_gruppe_kennung_form/);
      await expect(navGruppeSetzen(pool, { kennung: 'ok', name: 'x'.repeat(31), reihenfolge: 1, standardOffen: true, von: KONTO })).rejects.toThrow(/nav_gruppe_name_laenge/);
      await expect(navModulGruppeSetzen(pool, { modul: 'a', gruppe: 'Groß', von: KONTO })).rejects.toThrow(/nav_modul_gruppe_gruppe_form/);
    });
  });

  describe('zugangLesenMitNavigation', () => {
    it('Fachmodul ohne Freigabe: für den Betreuer weg, für den Betriebs-Admin da, auch in verschobener Gruppe', async () => {
      await modulEinfuegen('lager', 'fach', 'betriebs_admin');
      const betreuer = await lesen(zugang('betreuer'));
      const admin = await lesen(zugang('betriebs_admin'));
      const module = (z: Zugang) => (z.navigation?.gruppen ?? []).flatMap((g) => g.eintraege.map((e) => e.modul));
      expect(module(betreuer)).not.toContain('lager');
      expect(module(admin)).toContain('lager');

      await navModulGruppeSetzen(pool, { modul: 'lager', gruppe: 'betrieb', von: KONTO });
      expect(module(await lesen(zugang('betreuer')))).not.toContain('lager');
      expect((await lesen(zugang('betriebs_admin'))).navigation?.gruppen.find((g) => g.kennung === 'betrieb')?.eintraege.map((e) => e.modul)).toContain('lager');

      await betreuerDarf(pool, 'lager', 'lesen');
      expect(module(await lesen(zugang('betreuer')))).toContain('lager');
    });

    it('ein deaktiviertes Modul fehlt in der Navigation, und die Seite rendert mit dem Rest', async () => {
      await modulEinfuegen('lager', 'fach', 'betriebs_admin', 'fachlich', false);
      await modulEinfuegen('buero', 'fach', 'betriebs_admin');
      const gelesen = await lesen(zugang('betriebs_admin'));
      const nav = navigationFuerZugang('dashboard', gelesen);
      const app = buildApp({ nodeEnv: 'test' });
      try {
        const html = await app.render('zeitplan.eta', { titel: 'Zeitplan', nav, zeitplan: { stand: undefined, gruppen: [] } });

        expect(nav.gruppen.flatMap((gruppe) => gruppe.eintraege.map((e) => e.href))).toContain('/module/buero');
        expect(html).toContain('/module/buero');
        expect(html).not.toContain('/module/lager');
        expect(html).toContain('<h1>Zeitplan</h1>');
      } finally {
        await app.close();
      }
    });

    it('ein fehlerhaftes Manifest bricht nichts: das Modul fehlt, der Rest bleibt', async () => {
      await modulEinfuegen('gut', 'fach', 'betriebs_admin');
      await pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit)
         VALUES ('kaputt', 1, '{}'::jsonb, '{"x":1}'::jsonb, 'roh', $1, 'test', true, now())`,
        [pruefsummeBerechnen('roh')],
      );
      const ergebnis = await lesen(zugang('betriebs_admin'));
      const module = (ergebnis.navigation?.gruppen ?? []).flatMap((g) => g.eintraege.map((e) => e.modul));
      expect(module).toContain('gut');
      expect(module).not.toContain('kaputt');
      expect(module).toContain('kern');
    });

    it('Einstellungen und Erweiterungen fließen ein; Freigaben nur mit Repo-Wache', async () => {
      await navGruppeSetzen(pool, { kennung: 'erweiterungen', name: 'Pipeline', reihenfolge: 1, standardOffen: false, von: KONTO });
      const mit = await lesen(zugang('betreuer', { erweiterungen: [{ kennung: 'p', text: 'Pipeline', href: '/pipeline' }], freigaben: { offen: 1 } }));
      expect(mit.navigation?.gruppen.map((g) => [g.kennung, g.name, g.offen])).toEqual([
        ['erweiterungen', 'Pipeline', false],
        ['betrieb', 'Betrieb', true],
      ]);
      expect(mit.navigation?.gruppen[1]?.eintraege.map((e) => e.text)).toEqual(['Agenten', 'Zeitplan', 'Freigaben']);
      const ohne = await lesen(zugang('betreuer'));
      expect(ohne.navigation?.gruppen[0]?.eintraege.map((e) => e.text)).toEqual(['Agenten', 'Zeitplan']);
    });

    it('für jede Methode (auch POST nach einem Formularfehler), nicht für den Ereignisstrom, nur mit Sitzung samt zweitem Faktor', async () => {
      expect((await lesen(zugang('betreuer'), 'POST')).navigation?.gruppen.length).toBeGreaterThan(0);
      const strom = { method: 'GET', url: '/chat/ereignisse?x=1', log: { warn: () => undefined } } as unknown as FastifyRequest;
      expect((await zugangLesenMitNavigation(() => Promise.resolve(zugang('betreuer')), pool)(strom)).navigation).toBeUndefined();
      expect((await lesen(zugang('betreuer', { zweiterFaktorAktiv: false }))).navigation).toBeUndefined();
    });

    it('scheitert die Datenbank, lädt die Seite ohne Navigation', async () => {
      const kaputt = { query: () => Promise.reject(new Error('weg')) } as unknown as pg.Pool;
      const z = await zugangLesenMitNavigation(() => Promise.resolve(zugang('betreuer')), kaputt)(anfrage());
      expect(z.navigation).toBeUndefined();
    });
  });
});
