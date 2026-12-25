/**
 * Die Wirkung der Miete (COPI-261, G7): Ein ruhendes Modul führt nichts aus, Liste und Detail bleiben lesbar, Menü und Rechte
 * bleiben; das Ereignis `kern.modul-miete` kommt je Stufe genau einmal und steht in der Glocke. Nur mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Zugang } from '../src/auth/berechtigung.js';
import { berlinerTag } from '../src/chat/tageslimit.js';
import { modulGlockenEreignisseLesen } from '../src/ereignisse/speicher.js';
import type { PrivaterZugang } from '../src/installer/forgejo.js';
import { lizenzSchritt } from '../src/installer/lizenz.js';
import { glockenRechtZiel, glockenTitel } from '../src/ereignisse/kern-ereignisse.js';
import { buildApp } from '../src/server/app.js';
import { menueEintraege, registryLesen, widgetKatalog } from '../src/module/manifest/registry.js';
import { modulMieteMelden } from '../src/module/lizenz-melden.js';
import { aktiveModule } from '../src/module/modul-speicher.js';
import { modulEingriffErlaubt, modulHandelnErlaubt, modulLizenzHinweis, modulRuht } from '../src/module/sichtbarkeit.js';
import { KENNUNG, manifestBeispiel, modulInstalliert, installationenAbraeumen } from './modul-installation-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const TAG_MS = 86_400_000;
const HERKUNFT = `module.example.com/herausgeber/lager@${'a'.repeat(40)}`;
const ADMIN: Zugang = { angemeldet: true, zweiterFaktorAktiv: true, rolle: 'betriebs_admin', benutzerId: 'miete-konto' };

describe.skipIf(!testDatenbankUrl)('Modul zur Miete (echte Datenbank)', () => {
  let pool: pg.Pool;
  /** Berliner Kalendertage, wie der Kern rechnet; vom Mittag aus gezählt, damit keine Umstellung der Uhr den Tag verschiebt. */
  const tag = (inTagen: number): string => new Date(Date.parse(`${berlinerTag(new Date())}T12:00:00Z`) + inTagen * TAG_MS).toISOString().slice(0, 10);
  const manifest = manifestBeispiel({ widgets: [{ kennung: 'bestand', titel: 'Bestand', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_lager' } }] });

  const leeren = async (): Promise<void> => {
    await installationenAbraeumen(pool);
    await pool.query('TRUNCATE cockpit.modul_lizenz, cockpit.lizenz_pruefung, cockpit.modul_lizenz_meldung');
    await pool.query(`DELETE FROM cockpit.ereignis_zustellung`);
    await pool.query(`DELETE FROM cockpit.ereignis WHERE schluessel = 'kern.modul-miete'`);
  };

  async function lizenz(art: 'kauf' | 'miete', bis: string | null, herkunft = HERKUNFT): Promise<void> {
    await modulInstalliert(pool, manifest, '1.0.0', 'f'.repeat(64), herkunft);
    await pool.query('INSERT INTO cockpit.modul_lizenz (modul_kennung, art, bis) VALUES ($1, $2, $3)', [KENNUNG, art, bis]);
    await pool.query('INSERT INTO cockpit.lizenz_pruefung (versucht_am, gelesen_am) VALUES (now(), now())');
  }

  const modul = async () => {
    const gefunden = (await aktiveModule(pool)).find((kandidat) => kandidat.kennung === KENNUNG);
    if (gefunden === undefined) {
      throw new Error('Modul fehlt');
    }
    return gefunden;
  };

  const melden = (jetzt = new Date()): Promise<void> =>
    modulMieteMelden({ pool, versand: undefined, jetzt, log: { info: () => undefined, warn: () => undefined, error: (angaben: unknown) => expect(angaben).toBeUndefined() } } as never);

  const ereignisse = async (): Promise<{ stand: string; am: string }[]> =>
    (await pool.query<{ stand: string; am: string }>(`SELECT daten->>'stand' AS stand, daten->>'am' AS am FROM cockpit.ereignis WHERE schluessel = 'kern.modul-miete' ORDER BY id`)).rows;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
  });

  beforeEach(leeren);

  afterAll(async () => {
    await leeren();
    await pool.end();
  });

  it('liest die Lizenz nur zu Modulen aus der privaten Quelle', async () => {
    await lizenz('miete', tag(-20), `github.com/beispiel/lager@${'a'.repeat(40)}`);

    expect((await modul()).lizenz).toBeUndefined();
    expect(modulRuht(await modul())).toBe(false);
  });

  it('zählt ohne Zeile ab der Installation', async () => {
    await modulInstalliert(pool, manifest, '1.0.0', 'f'.repeat(64), HERKUNFT);

    const { lizenz: stand } = await modul();

    expect(stand).toMatchObject({ art: 'miete', bis: undefined, gelesenAm: undefined });
    expect(stand?.installiertAm.getTime()).toBeGreaterThan(Date.now() - TAG_MS);
  });

  it('lässt beim ruhenden Modul Rechte und Menü, nimmt aber seine Widgets aus dem Katalog', async () => {
    await lizenz('miete', tag(-20));
    const ruhend = await modul();
    const stand = await registryLesen(pool);

    expect(modulRuht(ruhend)).toBe(true);
    expect(modulHandelnErlaubt(ADMIN, ruhend)).toBe(true);
    expect(modulEingriffErlaubt(ADMIN, ruhend, 'buchen')).toBe(true);
    expect(menueEintraege(stand, ADMIN).length).toBe(menueEintraege({ ...stand, module: stand.module.map(({ lizenz: _weg, ...rest }) => rest) }, ADMIN).length);
    expect(widgetKatalog(stand, ADMIN).filter((eintrag) => eintrag.modul === KENNUNG)).toEqual([]);
  });

  it('lädt das Widget eines ruhenden Moduls nicht', async () => {
    const app = buildApp({ nodeEnv: 'test' }, { pool, jetzt: () => new Date(), sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }), zugangLesen: () => Promise.resolve(ADMIN) });
    const holen = async (): Promise<number> => (await app.inject({ method: 'GET', url: `/widget/${KENNUNG}.bestand` })).statusCode;
    await lizenz('miete', null);
    expect(await holen()).toBe(200);
    await pool.query('UPDATE cockpit.modul_lizenz SET bis = $1', [tag(-20)]);
    expect(await holen()).toBe(404);
    await app.close();
  });

  it('nennt vorher, in der Nachfrist und danach den jeweiligen Satz', async () => {
    await lizenz('miete', tag(30));
    expect(modulLizenzHinweis(await modul())).toMatch(/^Miete endet am /);
    await pool.query('UPDATE cockpit.modul_lizenz SET bis = $1', [tag(-2)]);
    expect(modulLizenzHinweis(await modul())).toMatch(/^Miete endete am .*ruht das Modul\.$/);
    await pool.query('UPDATE cockpit.modul_lizenz SET bis = $1', [tag(-20)]);
    expect(modulLizenzHinweis(await modul())).toContain('Zum Verlängern wenden Sie sich an Beispiel GmbH.');
    await pool.query('UPDATE cockpit.modul_lizenz SET bis = NULL');
    expect(modulLizenzHinweis(await modul())).toBeUndefined();
    expect(modulRuht(await modul())).toBe(false);
  });

  it('meldet Ende, sieben Tage vorher und das Ruhen je genau einmal', async () => {
    // Letzter bezahlter Tag in 10 Tagen: das Modul ruht in 25 Tagen.
    await lizenz('miete', tag(10));
    // Heute zählt die echte Uhrzeit, sonst läge das Einspielen in der Zukunft; später der Mittag, unabhängig von der Zeitumstellung.
    const in_ = (tage: number): Date => (tage === 0 ? new Date() : new Date(`${tag(tage)}T12:00:00Z`));
    const frisch = async (jetzt: Date): Promise<void> => {
      await pool.query('UPDATE cockpit.modul_lizenz SET gelesen_am = $1', [jetzt]);
      await pool.query('UPDATE cockpit.lizenz_pruefung SET gelesen_am = $1', [jetzt]);
      await melden(jetzt);
      await melden(jetzt);
    };

    await frisch(in_(0));
    expect((await ereignisse()).map((eintrag) => eintrag.stand)).toEqual(['endet']);
    await frisch(in_(17));
    expect((await ereignisse()).map((eintrag) => eintrag.stand)).toEqual(['endet']);
    await frisch(in_(18));
    expect((await ereignisse()).map((eintrag) => eintrag.stand)).toEqual(['endet', 'bald']);
    await frisch(in_(25));
    await frisch(in_(40));
    expect(await ereignisse()).toEqual([
      { stand: 'endet', am: tag(10) },
      { stand: 'bald', am: tag(25) },
      { stand: 'ruht', am: tag(25) },
    ]);
  });

  it('lässt nach dem Rückspielen auch beim Fehlschlag laufen, bis das Lesen gelingt, und meldet nichts Falsches', async () => {
    await lizenz('miete', null);
    await pool.query(`UPDATE cockpit.modul_lizenz SET gelesen_am = now() - interval '90 days'`);
    await pool.query(`UPDATE cockpit.lizenz_pruefung SET versucht_am = now() - interval '90 days', gelesen_am = now() - interval '90 days'`);
    let status = 503;
    const abh = {
      zugaenge: { kern: pool },
      holen: (): Promise<Response> => Promise.resolve(new Response(`module:\n  ${KENNUNG}: { art: miete }\n`, { status })),
      zugang: { host: 'module.example.com', schluessel: 'kunde-beispiel:zugang' } satisfies PrivaterZugang,
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
      pausen: new Map<string, number>(),
    };

    await lizenzSchritt(abh, new Date());
    await melden();

    expect(modulRuht(await modul())).toBe(false);
    expect(await ereignisse()).toEqual([]);

    status = 200;
    await pool.query(`UPDATE cockpit.lizenz_pruefung SET versucht_am = versucht_am - interval '5 minutes'`);
    await lizenzSchritt(abh, new Date());

    expect(modulRuht(await modul(), new Date(Date.now() + 2 * 60 * 60_000))).toBe(false);
  });

  it('meldet die übrigen Module, auch wenn bei einem das Ablegen scheitert', async () => {
    const zweites = manifestBeispiel({ kennung: 'zweitlager', ansicht: { ...manifest.ansicht, kennung: 'zweitlager' } });
    await lizenz('miete', tag(-20));
    await modulInstalliert(pool, zweites, '1.0.0', 'f'.repeat(64), HERKUNFT);
    await pool.query(`INSERT INTO cockpit.modul_lizenz (modul_kennung, art, bis) VALUES ('zweitlager', 'miete', $1)`, [tag(-20)]);
    let scheitern = true;
    const gestoert = new Proxy(pool, {
      get: (ziel, name) => {
        const wert = Reflect.get(ziel, name) as unknown;
        if (name === 'query') {
          return (text: string, werte?: unknown[]) => {
            if (scheitern && text.startsWith('UPDATE cockpit.modul_lizenz_meldung')) {
              scheitern = false;
              return Promise.reject(new Error('Ablegen gescheitert'));
            }
            return ziel.query(text, werte);
          };
        }
        return typeof wert === 'function' ? (wert.bind(ziel) as unknown) : wert;
      },
    });
    const fehler: unknown[] = [];
    const still = (): void => undefined;

    try {
      await modulMieteMelden({ pool: gestoert, versand: undefined, jetzt: new Date(), log: { info: still, warn: still, error: (angaben: unknown) => void fehler.push(angaben) } } as never);
      const gemeldet = await pool.query<{ modul: string }>(`SELECT DISTINCT daten->>'modul' AS modul FROM cockpit.ereignis WHERE schluessel = 'kern.modul-miete' ORDER BY 1`);

      expect(gemeldet.rows.map((zeile) => zeile.modul)).toEqual([KENNUNG, 'zweitlager'].sort());
      expect(fehler).toHaveLength(1);
    } finally {
      await pool.query(`DELETE FROM cockpit.modul WHERE kennung = 'zweitlager'`);
    }
  });

  it('meldet eine erneute Kündigung zum selben Datum wieder', async () => {
    await lizenz('miete', tag(30));
    await melden();
    await pool.query('UPDATE cockpit.modul_lizenz SET bis = NULL');
    await melden();
    await pool.query('UPDATE cockpit.modul_lizenz SET bis = $1', [tag(30)]);
    await melden();
    await melden();

    expect((await ereignisse()).map((eintrag) => eintrag.stand)).toEqual(['endet', 'endet']);
  });

  it('rechnet Widgets und Hinweisseite mit der Uhr der Anwendung', async () => {
    await lizenz('miete', tag(30));
    const app = buildApp({ nodeEnv: 'test' }, { pool, jetzt: () => new Date(Date.now() + 90 * TAG_MS), sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }), zugangLesen: () => Promise.resolve(ADMIN) });

    expect((await app.inject({ method: 'GET', url: `/widget/${KENNUNG}.bestand` })).statusCode).toBe(404);
    await app.close();
  });

  it('meldet nichts bei Kauf und laufender Miete', async () => {
    await lizenz('miete', null);
    await melden();
    await pool.query(`UPDATE cockpit.modul_lizenz SET art = 'kauf', gelesen_am = now() - interval '90 days'`);
    await melden();

    expect(await ereignisse()).toEqual([]);
  });

  it('stellt das Ereignis in die Glocke dessen, der Module verwaltet', async () => {
    await lizenz('miete', tag(-20));
    await melden();

    const gelesen = await modulGlockenEreignisseLesen(pool, 'miete-konto', new Date(Date.now() - TAG_MS), 10);

    expect(gelesen.map((eintrag) => eintrag.schluessel)).toContain('kern.modul-miete');
    expect(glockenRechtZiel('kern.modul-miete', {})).toBe('/verwaltung/system/module');
    expect(glockenTitel('kern.modul-miete', { modul: KENNUNG, stand: 'ruht' })).toBe(`Miete eines Moduls: ${KENNUNG} ruht`);
  });
});
