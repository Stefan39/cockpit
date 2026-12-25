/**
 * Das Datenmodell der Modul-Installation (COPI-261, Migration 0082): Prüfungen, der Antrag `modul-installieren` und was
 * die Datenbank daran festhält — dazu die Speicher und die Agenten-API.
 *
 * Läuft nur mit `TEST_DATABASE_URL`.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrationenAnwenden, migrationZuruecknehmen } from '../src/datenbank/migrationen.js';
import { installerMelden, installerStand } from '../src/installer/installer-speicher.js';
import { pruefungAbschliessen, pruefungAnfragen, pruefungLesen, type PruefungErgebnis } from '../src/installer/pruefung-speicher.js';
import { apiTokenAnlegen } from '../src/intern/token-speicher.js';
import { aktiveModule } from '../src/module/modul-speicher.js';
import { buildApp } from '../src/server/app.js';
import { eingriffWeiterschalten } from '../src/status/eingriff-speicher.js';
import { modulUpdateBeantragen, offenerAntragVorhanden } from '../src/status/update-antrag-speicher.js';
import { eingriffIn, protokollMarke, protokollSeit, wieImBetrieb } from './hilfen.js';
import { leereDatenbankAnlegen, type LeereDatenbank, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { testDatenbankUrl } from './testdatenbank.js';

const SUMME = 'a'.repeat(64);
const ANDERE_SUMME = 'b'.repeat(64);
const COMMIT = 'c'.repeat(40);
const KENNUNG = 'installtest';

const BLOCK = {
  kennung: KENNUNG,
  menuename: 'Installationstest',
  ansicht: 'liste-detail',
  view: 'v_modul_installtest',
  spalten: [{ name: 'titel', label: 'Titel' }],
  rollen: ['betriebs_admin'],
  eingriffe: [],
};

const GEPRUEFT: PruefungErgebnis = {
  status: 'geprueft',
  commit: COMMIT,
  inhaltSumme: SUMME,
  manifest: { kennung: KENNUNG },
  schritte: { migrationen: [] },
  fremd: false,
};

async function abraeumen(pool: pg.Pool): Promise<void> {
  await pool.query('DELETE FROM cockpit.eingriff');
  await pool.query('DELETE FROM cockpit.modul_pruefung');
  await pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [KENNUNG]);
  await pool.query('DELETE FROM cockpit.installer');
  await pool.query('DELETE FROM cockpit.instanz');
  await pool.query('DELETE FROM cockpit.api_token');
}

async function anfragen(pool: pg.Pool): Promise<number> {
  return pruefungAnfragen(pool, { quelle: 'github.com/beispiel/modul', version: '1.0.0', konto: 'konto-1' });
}

async function geprueftePruefung(pool: pg.Pool): Promise<number> {
  const id = await anfragen(pool);
  await pruefungAbschliessen(pool, id, GEPRUEFT);
  return id;
}

async function installationAnlegen(pool: pg.Pool, pruefung: number, kennung: string = KENNUNG): Promise<number> {
  const zeile = await pool.query<{ id: number }>(
    `INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von)
     VALUES ('modul-installieren', $1, $2, 'konto-1') RETURNING id::int AS id`,
    [kennung, pruefung],
  );
  return zeile.rows[0]?.id ?? 0;
}

async function schalten(pool: pg.Pool, id: number, ...schritte: string[]): Promise<void> {
  for (const schritt of schritte) {
    await pool.query('UPDATE cockpit.eingriff SET status = $2 WHERE id = $1', [id, schritt]);
  }
}

async function modulZeile(pool: pg.Pool, summe: string | null, aktiv = true, viewSchema: string | null = null): Promise<void> {
  await pool.query(
    `INSERT INTO cockpit.modul (kennung, version, block, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit,
                                paket_version, inhalt_summe, view_schema)
     VALUES ($1, 1, $2::jsonb, 'roh', $3, 'test', $4, CASE WHEN $4 THEN now() END, $5, $6, $7)`,
    [KENNUNG, JSON.stringify(BLOCK), SUMME, aktiv, summe === null ? null : '1.0.0', summe, summe === null ? viewSchema : (viewSchema ?? 'paket')],
  );
}

describe.skipIf(!testDatenbankUrl)('Modul-Installation: Datenmodell (echte Datenbank)', () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
  });

  beforeEach(async () => {
    await abraeumen(pool);
  });

  afterAll(async () => {
    await abraeumen(pool);
    await pool.end();
  });

  describe('Prüfung', () => {
    it('beginnt als offen und wird mit Protokolleintrag angefragt', async () => {
      const marke = await protokollMarke(pool);

      const id = await anfragen(pool);

      expect(await pruefungLesen(pool, id)).toMatchObject({
        id,
        quelle: 'github.com/beispiel/modul',
        version: '1.0.0',
        status: 'offen',
        angefragtVon: 'konto-1',
        commit: undefined,
        abgeschlossenAm: undefined,
      });
      expect((await protokollSeit(pool, marke)).map((e) => e.art)).toEqual(['modul_pruefung_angefragt']);
    });

    it('kennt eine unbekannte Nummer nicht', async () => {
      expect(await pruefungLesen(pool, 999_999)).toBeUndefined();
    });

    it('wird geprueft mit Ergebnis und Zeitpunkt, danach ändert sich nichts mehr', async () => {
      const id = await anfragen(pool);

      expect(await pruefungAbschliessen(pool, id, GEPRUEFT)).toBe(true);

      const gelesen = await pruefungLesen(pool, id);
      expect(gelesen).toMatchObject({ status: 'geprueft', commit: COMMIT, inhaltSumme: SUMME, manifest: { kennung: KENNUNG }, schritte: { migrationen: [] }, fremd: false, grund: undefined });
      expect(gelesen?.abgeschlossenAm).toBeInstanceOf(Date);
      expect(await pruefungAbschliessen(pool, id, { status: 'abgelehnt', grund: 'zu spät' })).toBe(false);
      await expect(pool.query(`UPDATE cockpit.modul_pruefung SET fremd = true WHERE id = $1`, [id])).rejects.toThrow(/modul_pruefung_abgeschlossen/);
      await expect(pool.query(`UPDATE cockpit.modul_pruefung SET status = 'offen' WHERE id = $1`, [id])).rejects.toThrow(/modul_pruefung_abgeschlossen/);
    });

    it('wird abgelehnt mit Grund, der auf die Länge der Spalte gekürzt wird', async () => {
      const id = await anfragen(pool);

      await pruefungAbschliessen(pool, id, { status: 'abgelehnt', grund: 'x'.repeat(1500) });

      expect(await pruefungLesen(pool, id)).toMatchObject({ status: 'abgelehnt', grund: 'x'.repeat(1000) });
      await expect(pool.query(`UPDATE cockpit.modul_pruefung SET status = 'geprueft' WHERE id = $1`, [id])).rejects.toThrow(/modul_pruefung_abgeschlossen/);
    });

    it.each([
      ['geprueft ohne Ergebnis', `status = 'geprueft'`, /modul_pruefung_ergebnis_passt/],
      ['abgelehnt ohne Grund', `status = 'abgelehnt'`, /modul_pruefung_ergebnis_passt/],
      ['offen mit Grund', `grund = 'x'`, /modul_pruefung_ergebnis_passt/],
      ['ein Commit, der keiner ist', `status = 'abgelehnt', grund = 'x', "commit" = 'abc'`, /modul_pruefung_commit_form/],
      ['eine Inhaltssumme, die keine ist', `status = 'abgelehnt', grund = 'x', inhalt_summe = 'abc'`, /modul_pruefung_inhalt_summe_form/],
      ['eine andere Quelle', `quelle = 'anderswo'`, /modul_pruefung_unveraenderlich/],
    ])('weist ab: %s', async (_name, setzen, grund) => {
      const id = await anfragen(pool);

      await expect(pool.query(`UPDATE cockpit.modul_pruefung SET ${setzen} WHERE id = $1`, [id])).rejects.toThrow(grund);
      expect(await pruefungLesen(pool, id)).toMatchObject({ status: 'offen', quelle: 'github.com/beispiel/modul' });
    });

    it('beginnt nie abgeschlossen', async () => {
      await expect(
        pool.query(`INSERT INTO cockpit.modul_pruefung (quelle, version, angefragt_von, status, grund) VALUES ('q', '1', 'k', 'abgelehnt', 'x')`),
      ).rejects.toThrow(/modul_pruefung_start_status/);
    });

    it('wird nie gelöscht', async () => {
      await anfragen(pool);

      await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.modul_pruefung')).rejects.toThrow(/nie_loeschen/);
    });
  });

  describe('Installer', () => {
    it('fehlt ohne Meldung', async () => {
      expect(await installerStand(pool, new Date())).toBe('fehlt');
    });

    it('ist verbunden bis kurz vor zwei Minuten, danach fehlt er', async () => {
      await installerMelden(pool, '2.8.0');
      await installerMelden(pool, '2.8.1');
      const zeilen = await pool.query<{ version: string; gemeldet_am: Date }>('SELECT version, gemeldet_am FROM cockpit.installer');
      const gemeldet = zeilen.rows[0]?.gemeldet_am.getTime() ?? 0;

      expect(zeilen.rows.map((z) => z.version)).toEqual(['2.8.1']);
      expect(await installerStand(pool, new Date(gemeldet + 119_000))).toBe('verbunden');
      expect(await installerStand(pool, new Date(gemeldet + 120_000))).toBe('fehlt');
    });

    it('wird nie gelöscht', async () => {
      await installerMelden(pool, '2.8.0');

      await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.installer')).rejects.toThrow(/nie_loeschen/);
    });
  });

  describe('Antrag modul-installieren', () => {
    it('nimmt eine geprüfte Prüfung mit der Kennung des Manifests', async () => {
      const id = await installationAnlegen(pool, await geprueftePruefung(pool));

      expect(id).toBeGreaterThan(0);
    });

    it('weist eine offene und eine abgelehnte Prüfung ab', async () => {
      const offen = await anfragen(pool);
      const abgelehnt = await anfragen(pool);
      await pruefungAbschliessen(pool, abgelehnt, { status: 'abgelehnt', grund: 'kaputt' });

      await expect(installationAnlegen(pool, offen)).rejects.toThrow(/eingriff_ohne_pruefung/);
      await expect(installationAnlegen(pool, abgelehnt)).rejects.toThrow(/eingriff_ohne_pruefung/);
    });

    it('weist eine Kennung ab, die nicht die des Manifests ist', async () => {
      await expect(installationAnlegen(pool, await geprueftePruefung(pool), 'anderes')).rejects.toThrow(/eingriff_ohne_pruefung/);
    });

    const digest = (zeichen: string): string => `sha256:${zeichen.repeat(64)}`;
    const IMAGE = { art: 'cockpit-image', ziel_digest: digest('a'), digest_vorher: digest('b') };
    const MODUL = { art: 'modul', modul_kennung: KENNUNG, ziel_commit: '8d41e07', herkunft_vorher: 'x' };
    const INSTALLATION = { art: 'modul-installieren', modul_kennung: KENNUNG };

    async function einfuegen(zeile: Readonly<Record<string, string>>, mitPruefung: boolean): Promise<void> {
      const werte: Record<string, string | number> = { ...zeile, beantragt_von: 'k', ...(mitPruefung ? { pruefung_id: await geprueftePruefung(pool) } : {}) };
      const spalten = Object.keys(werte);
      await pool.query(`INSERT INTO cockpit.eingriff (${spalten.join(', ')}) VALUES (${spalten.map((_, i) => `$${String(i + 1)}`).join(', ')})`, Object.values(werte));
    }

    it.each<[string, Record<string, string>, boolean, RegExp]>([
      ['ohne Prüfung', INSTALLATION, false, /eingriff_ohne_pruefung/],
      ['mit Ziel-Commit', { ...INSTALLATION, ziel_commit: '8d41e07' }, true, /eingriff_art_passt/],
      ['cockpit-image mit Prüfung', IMAGE, true, /eingriff_art_passt/],
      ['modul mit Prüfung', MODUL, true, /eingriff_art_passt/],
    ])('weist ab: %s', async (_name, zeile, mitPruefung, grund) => {
      await expect(einfuegen(zeile, mitPruefung)).rejects.toThrow(grund);
    });

    it('nimmt cockpit-image und modul ohne Prüfung: abgewiesen war nur sie', async () => {
      await einfuegen(IMAGE, false);
      await einfuegen(MODUL, false);

      expect((await pool.query('SELECT art FROM cockpit.eingriff ORDER BY id')).rows).toEqual([{ art: 'cockpit-image' }, { art: 'modul' }]);
    });

    it('lässt die Prüfung nach dem Antrag nicht mehr wechseln', async () => {
      const id = await installationAnlegen(pool, await geprueftePruefung(pool));
      const andere = await geprueftePruefung(pool);

      await expect(pool.query('UPDATE cockpit.eingriff SET pruefung_id = $2 WHERE id = $1', [id, andere])).rejects.toThrow(/eingriff_unveraenderlich/);
    });

    it('hat keine Ziel-Version', async () => {
      const id = await installationAnlegen(pool, await geprueftePruefung(pool));

      await expect(pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben', ziel_version = '1.0.0' WHERE id = $1`, [id])).rejects.toThrow(/eingriff_ziel_version_passt/);
    });

    it.each([
      ['ohne Zeile', async (): Promise<void> => undefined],
      ['mit anderer Summe', (p: pg.Pool) => modulZeile(p, ANDERE_SUMME)],
      ['ohne Summe', (p: pg.Pool) => modulZeile(p, null)],
      ['mit passender, aber nicht aktiver Zeile', (p: pg.Pool) => modulZeile(p, SUMME, false)],
    ])('ist nicht erledigt %s', async (_name, vorbereiten) => {
      const id = await installationAnlegen(pool, await geprueftePruefung(pool));
      await schalten(pool, id, 'freigegeben', 'laeuft');
      await vorbereiten(pool);

      await expect(schalten(pool, id, 'erledigt')).rejects.toThrow(/eingriff_ohne_beleg/);
    });

    it('ist erledigt, wenn die aktive Zeile die Inhaltssumme der Prüfung trägt', async () => {
      const id = await installationAnlegen(pool, await geprueftePruefung(pool));
      await schalten(pool, id, 'freigegeben', 'laeuft');
      await modulZeile(pool, SUMME);

      await schalten(pool, id, 'erledigt');

      expect((await pool.query('SELECT status FROM cockpit.eingriff WHERE id = $1', [id])).rows[0]).toEqual({ status: 'erledigt' });
    });
  });

  describe('höchstens ein offener Antrag je Modul', () => {
    const modulAntrag = (kennung: string) =>
      pool.query(
        `INSERT INTO cockpit.eingriff (art, modul_kennung, ziel_commit, herkunft_vorher, beantragt_von)
         VALUES ('modul', $1, '8d41e07', 'x', 'k')`,
        [kennung],
      );

    it('gilt für zwei Installationen', async () => {
      const pruefung = await geprueftePruefung(pool);
      await installationAnlegen(pool, pruefung);

      await expect(installationAnlegen(pool, pruefung)).rejects.toMatchObject({ constraint: 'eingriff_ein_offener_antrag' });
    });

    it('gilt für modul nach modul-installieren und umgekehrt', async () => {
      const pruefung = await geprueftePruefung(pool);
      const id = await installationAnlegen(pool, pruefung);
      await expect(modulAntrag(KENNUNG)).rejects.toMatchObject({ constraint: 'eingriff_ein_offener_antrag' });
      await schalten(pool, id, 'zurueckgezogen');

      await modulAntrag(KENNUNG);

      await expect(installationAnlegen(pool, pruefung)).rejects.toMatchObject({ constraint: 'eingriff_ein_offener_antrag' });
    });

    it('sperrt weder ein anderes Modul noch das Cockpit-Image', async () => {
      await installationAnlegen(pool, await geprueftePruefung(pool));

      await modulAntrag('anderes');
      await eingriffIn(pool, 'beantragt');
      await expect(eingriffIn(pool, 'beantragt')).rejects.toMatchObject({ constraint: 'eingriff_ein_offener_antrag' });
    });

    it('sieht der Speicher des Update-Antrags: offen, und kein zweiter Antrag', async () => {
      await installationAnlegen(pool, await geprueftePruefung(pool));

      expect(await offenerAntragVorhanden(pool, KENNUNG)).toBe(true);
      expect(await offenerAntragVorhanden(pool)).toBe(false);
      expect(
        await modulUpdateBeantragen(pool, {
          modul: KENNUNG,
          zielCommit: '8d41e07',
          herkunftVorher: 'x',
          kontoId: 'konto-1',
          freigabe: { erwartet: 'rueckfrage', direktMoeglich: false },
        }),
      ).toEqual({ ok: false, grund: 'offen' });
    });
  });

  describe('Registry', () => {
    it('liest ohne view_schema das Schema cockpit und keine Paket-Version', async () => {
      await modulZeile(pool, null);

      const modul = (await aktiveModule(pool)).find((m) => m.kennung === KENNUNG);

      expect(modul).toMatchObject({ viewSchema: 'cockpit', installiert: false });
      expect(modul?.paketVersion).toBeUndefined();
    });

    it('liest view_schema und paket_version, beide unveränderlich', async () => {
      await modulZeile(pool, SUMME, true, 'installtest');

      const modul = (await aktiveModule(pool)).find((m) => m.kennung === KENNUNG);

      expect(modul).toMatchObject({ viewSchema: 'installtest', installiert: true, paketVersion: '1.0.0' });
      for (const setzen of [`view_schema = 'x'`, `paket_version = '2'`, `inhalt_summe = '${ANDERE_SUMME}'`]) {
        await expect(pool.query(`UPDATE cockpit.modul SET ${setzen} WHERE kennung = $1`, [KENNUNG])).rejects.toThrow(/modul_unveraenderlich/);
      }
    });
  });

  it.each(['cockpit', 'public', 'information_schema', 'pg_catalog', 'pg_temp_3', ' '])('lehnt view_schema „%s" ab', async (viewSchema) => {
    await expect(modulZeile(pool, SUMME, true, viewSchema)).rejects.toThrow(/modul_view_schema_/);
  });

  describe('Agenten-API', () => {
    let app: FastifyInstance;
    let token: string;
    let id: number;

    beforeEach(async () => {
      token = (await apiTokenAnlegen(pool, { name: 'admin-agent', scopes: ['eingriff_verwalten'] })).token;
      app = buildApp({ nodeEnv: 'test' }, { pool });
      await app.ready();
      id = await installationAnlegen(pool, await geprueftePruefung(pool));
    });

    afterEach(async () => {
      await app.close();
    });

    const lesen = (url: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    const senden = (rumpf: unknown) =>
      app.inject({
        method: 'POST',
        url: `/intern/eingriffe/${String(id)}/status`,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        payload: JSON.stringify(rumpf),
      });
    const ids = async (url: string): Promise<number[]> => (await lesen(url)).json<{ eingriffe: { id: number }[] }>().eingriffe.map((e) => e.id);

    it('zeigt die Installation nur auf Nachfrage', async () => {
      const image = await eingriffIn(pool, 'beantragt');

      expect(await ids('/intern/eingriffe')).toEqual([image]);
      expect(await ids('/intern/eingriffe?status=offen')).toEqual([image]);
      expect(await ids('/intern/eingriffe?art=modul-installieren')).toEqual([id]);
      expect(await ids('/intern/eingriffe?art=modul-installieren&status=beantragt')).toEqual([id]);
      expect(await ids('/intern/eingriffe?art=cockpit-image')).toEqual([image]);
      expect((await lesen('/intern/eingriffe?art=alles')).statusCode).toBe(400);
    });

    it('nennt an der Installation die Prüfung', async () => {
      const antwort = await lesen(`/intern/eingriffe/${String(id)}`);

      expect(antwort.json<{ eingriff: Record<string, unknown> }>().eingriff).toMatchObject({
        art: 'modul-installieren',
        modul: KENNUNG,
        pruefung: { quelle: 'github.com/beispiel/modul', version: '1.0.0', commit: COMMIT, inhalt_summe: SUMME, fremd: false },
      });
    });

    it('gibt nur auf die Inhaltssumme der Prüfung frei', async () => {
      expect((await senden({ status: 'freigegeben', inhalt_summe: ANDERE_SUMME })).json()).toEqual({ fehler: 'ziel_passt_nicht' });
      expect((await senden({ status: 'freigegeben', ziel_commit: COMMIT })).json()).toEqual({ fehler: 'ziel_passt_nicht' });
      expect((await senden({ status: 'freigegeben', inhalt_summe: SUMME, ziel_commit: COMMIT })).statusCode).toBe(400);
      const marke = await protokollMarke(pool);

      const antwort = await senden({ status: 'freigegeben', inhalt_summe: SUMME });

      expect(antwort.statusCode).toBe(200);
      expect((await protokollSeit(pool, marke)).map((e) => e.art)).toEqual(['update_freigegeben']);
    });

    it.each(['laeuft', 'fehlgeschlagen'])('nimmt „%s" vom Agenten nicht an', async (status) => {
      await schalten(pool, id, 'freigegeben', ...(status === 'fehlgeschlagen' ? ['laeuft'] : []));
      const marke = await protokollMarke(pool);

      const antwort = await senden({ status });

      expect(antwort.statusCode).toBe(409);
      expect(antwort.json()).toEqual({ fehler: 'nur_installer' });
      expect(await protokollSeit(pool, marke)).toEqual([]);
    });

    it('protokolliert den Fehlschlag des Installers als Installation', async () => {
      await schalten(pool, id, 'freigegeben', 'laeuft');
      const marke = await protokollMarke(pool);

      const ergebnis = await eingriffWeiterschalten(pool, id, { nach: 'fehlgeschlagen', grund: 'Migration 0001' }, 'installer', new Date());

      expect(ergebnis.ok).toBe(true);
      expect((await protokollSeit(pool, marke)).map((e) => e.art)).toEqual(['modul_installation_fehlgeschlagen']);
    });
  });
});

describe.skipIf(!testDatenbankUrl)('Migration 0082 vor und zurück', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
  let datenbank: LeereDatenbank;
  let pool: pg.Pool;

  beforeEach(async () => {
    datenbank = await leereDatenbankAnlegen(testDatenbankUrl ?? '');
    pool = datenbank.neuerPool();
    await migrationenAnwenden(pool);
  });

  afterEach(async () => {
    await datenbank.aufraeumen();
  });

  async function zurueck(): Promise<void> {
    for (;;) {
      const id = await migrationZuruecknehmen(pool);
      if (id === undefined || id.startsWith('0082_')) {
        return;
      }
    }
  }

  const stand = async (): Promise<unknown> =>
    (
      await pool.query(
        `SELECT to_regclass('cockpit.modul_pruefung') IS NOT NULL AS pruefung,
                to_regclass('cockpit.installer') IS NOT NULL AS installer,
                pg_get_indexdef('cockpit.eingriff_ein_offener_antrag'::regclass) AS offen,
                pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'eingriff_art_passt')) AS art,
                pg_get_functiondef('cockpit.modul_pruefen'::regproc) AS modul,
                (SELECT array_agg(art ORDER BY art) FROM cockpit.protokoll_art) AS arten`,
      )
    ).rows[0];

  it('geht up, down und wieder up mit demselben Ergebnis', async () => {
    const oben = await stand();

    await zurueck();
    expect(await stand()).toMatchObject({ pruefung: false, installer: false });
    await migrationenAnwenden(pool);

    expect(await stand()).toEqual(oben);
  });

  it('gibt die Sperre des Installers niemandem, auch nicht über voreingestellte Rechte', async () => {
    const rolle = `voreingestellt_${randomBytes(5).toString('hex')}`;
    await zurueck();
    await pool.query(`CREATE ROLE ${rolle}`);
    try {
      await pool.query(`GRANT USAGE ON SCHEMA cockpit TO ${rolle};
        ALTER DEFAULT PRIVILEGES IN SCHEMA cockpit GRANT ALL ON TABLES TO ${rolle} WITH GRANT OPTION;
        ALTER DEFAULT PRIVILEGES IN SCHEMA cockpit GRANT SELECT ON TABLES TO PUBLIC;`);

      await migrationenAnwenden(pool);

      const sperren = async (tabelle: string): Promise<void> => {
        const client = await pool.connect();
        try {
          await client.query(`BEGIN; SET LOCAL ROLE ${rolle}`);
          await client.query(`LOCK TABLE cockpit.${tabelle} IN ACCESS SHARE MODE`);
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
      };
      // Die Voreinstellung wirkt: an der Nachbartabelle hat die Rolle ihre Rechte.
      await sperren('installer');
      await expect(sperren('installer_sperre')).rejects.toThrow(/permission denied/);
      const fremde = await pool.query(`SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = 'cockpit.installer_sperre'::regclass AND a.grantee <> c.relowner`);
      expect(fremde.rowCount).toBe(0);
    } finally {
      await pool.query(`DROP OWNED BY ${rolle}; DROP ROLE ${rolle};`);
    }
  });

  it('scheitert laut, solange es einen Installations-Antrag gibt', async () => {
    await installationAnlegen(pool, await geprueftePruefung(pool));

    await expect(zurueck()).rejects.toThrow(/Migration 0082_modul_installation fehlgeschlagen: .*eingriff_art_/);
  });
});
