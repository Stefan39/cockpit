/**
 * Die Agenten-API zu Aufträgen zwischen Modulen (COPI-260) gegen eine echte PostgreSQL: abholen (`?an=`), Ergebnisse lesen (`?von=`),
 * annehmen und erledigen, mit Rechten, Zuständen und der Prüfung der Ergebnis-Adresse.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiTokenAnlegen } from '../src/intern/token-speicher.js';
import { buildApp } from '../src/server/app.js';
import { deaktivieren, einspielen, quelleAbbauen, quelleAnlegen, wissenManifest, zielManifest } from './auftrag-hilfen.js';
import { kontenLoeschen, protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;
const ANNA = { id: 'konto-anna', name: 'Anna Albers' };
const PFAD = '/intern/vorgaenge/auftraege';
const URL_OK = 'https://tickets.example.org/browse/ABC-1';
const TICKET = { schluessel: 'ABC-1', url: URL_OK };
const ZEIT = expect.stringMatching(/^\d{4}-.*Z$/) as string;

describe.skipIf(!datenbankUrl)('Agenten-API zu Aufträgen (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let lesen: string;
  let schreiben: string;
  let schreibenId: number;

  async function anlegen(vorgang: string, an = 'tickets', von = 'wissen'): Promise<string> {
    const ergebnis = await pool.query<{ id: string }>(
      `INSERT INTO cockpit.auftrag (von_modul, vorgang_id, kennung, an_modul, faehigkeit, inhalt, domains, beauftragt_von)
       VALUES ($1, $2, 'ticket', $3, 'anlegen', $4::jsonb, '{tickets.example.org}', $5) RETURNING id::text AS id`,
      [von, vorgang, an, JSON.stringify({ titel: `Titel ${vorgang}`, beschreibung: null }), ANNA.id],
    );
    return ergebnis.rows[0]?.id ?? '';
  }

  const zurueckziehen = (id: string) => pool.query('UPDATE cockpit.auftrag SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1', [id, ANNA.id]);

  async function holen(query: string, mit = lesen) {
    const antwort = await app.inject({ method: 'GET', url: `${PFAD}${query}`, headers: { authorization: `Bearer ${mit}` } });
    return { status: antwort.statusCode, json: antwort.json<Record<string, unknown>>() };
  }

  async function melden(id: string, schritt: 'angenommen' | 'erledigt', rumpf?: unknown, modul = 'tickets', mit = schreiben) {
    const antwort = await app.inject({
      method: 'POST',
      url: `${PFAD}/${id}/${schritt}?modul=${modul}`,
      headers: { authorization: `Bearer ${mit}`, ...(rumpf === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(rumpf === undefined ? {} : { payload: JSON.stringify(rumpf) }),
    });
    return { status: antwort.statusCode, json: antwort.json<Record<string, unknown>>() };
  }

  async function angenommener(vorgang = 'idee-1'): Promise<string> {
    const id = await anlegen(vorgang);
    expect((await melden(id, 'angenommen')).status).toBe(200);
    return id;
  }

  async function stand(id: string) {
    return (
      await pool.query<{ angenommen: boolean; schluessel: string | null; url: string | null }>(
        'SELECT angenommen_am IS NOT NULL AS angenommen, ergebnis_schluessel AS schluessel, ergebnis_url AS url FROM cockpit.auftrag WHERE id = $1',
        [id],
      )
    ).rows[0];
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    await quelleAnlegen(pool);
    app = buildApp({ nodeEnv: 'test' }, { pool });
    await app.ready();
  });

  beforeEach(async () => {
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, $2, 'anna@example.org', true, 'betrieb_mitarbeiter')`, [ANNA.id, ANNA.name]);
    await einspielen(pool, wissenManifest());
    await einspielen(pool, zielManifest());
    await einspielen(pool, zielManifest('anlegen', 'andere'));
    lesen = (await apiTokenAnlegen(pool, { name: 'tickets-lesen', scopes: ['vorgang_lesen'] })).token;
    const zugang = await apiTokenAnlegen(pool, { name: 'tickets-schreiben', scopes: ['modul_schreiben'] });
    schreiben = zugang.token;
    schreibenId = zugang.id;
  });

  afterAll(async () => {
    await app.close();
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await pool.query('DELETE FROM cockpit.modul');
    await quelleAbbauen(pool);
    await pool.end();
  });

  describe('GET ?an=', () => {
    it('liefert offene und angenommene Aufträge an dieses Modul, älteste zuerst, ohne erledigte, zurückgezogene und fremde', async () => {
      const alt = await angenommener('idee-1');
      const erledigt = await angenommener('idee-2');
      await melden(erledigt, 'erledigt', TICKET);
      await zurueckziehen(await anlegen('idee-3'));
      await anlegen('idee-4', 'andere');
      const jung = await anlegen('idee-5');

      const { status, json } = await holen('?an=tickets');

      expect(status).toBe(200);
      const gemeinsam = { von_modul: 'wissen', faehigkeit: 'anlegen', von: ANNA.name, am: ZEIT };
      expect(json).toEqual({
        auftraege: [
          { ...gemeinsam, id: alt, vorgang_id: 'idee-1', inhalt: { titel: 'Titel idee-1', beschreibung: null }, angenommen: true },
          { ...gemeinsam, id: jung, vorgang_id: 'idee-5', inhalt: { titel: 'Titel idee-5', beschreibung: null }, angenommen: false },
        ],
      });
    });

    it('höchstens 200, die ältesten', async () => {
      await pool.query(
        `INSERT INTO cockpit.auftrag (von_modul, vorgang_id, kennung, an_modul, faehigkeit, inhalt, domains, beauftragt_von)
         SELECT 'wissen', 'v-' || n, 'ticket', 'tickets', 'anlegen', '{"titel": "T", "beschreibung": null}', '{tickets.example.org}', $1 FROM generate_series(1, 201) n ORDER BY n`,
        [ANNA.id],
      );

      const { json } = await holen('?an=tickets');

      const vorgaenge = (json.auftraege as { vorgang_id: string }[]).map((auftrag) => auftrag.vorgang_id);
      expect(vorgaenge).toHaveLength(200);
      expect([vorgaenge[0], vorgaenge[199]]).toEqual(['v-1', 'v-200']);
    });

    it('bestehende Aufträge eines deaktivierten Quellmoduls bleiben abholbar', async () => {
      const id = await anlegen('idee-1');
      await deaktivieren(pool, 'wissen');

      expect((await holen('?an=tickets')).json).toMatchObject({ auftraege: [{ id }] });
      expect((await melden(id, 'angenommen')).status).toBe(200);
      expect((await melden(id, 'erledigt', TICKET)).status).toBe(200);
    });
  });

  describe('GET ?von=', () => {
    it('liefert nur die erledigten Aufträge dieses Moduls, jüngste zuerst', async () => {
      const erster = await angenommener('idee-1');
      const zweiter = await angenommener('idee-2');
      await angenommener('idee-3');
      const fremd = await anlegen('idee-4', 'tickets', 'andere');
      await melden(fremd, 'angenommen');
      await melden(fremd, 'erledigt', TICKET);
      // Der jüngere Auftrag wird zuerst erledigt: sortiert wird nach der Erledigung.
      await melden(zweiter, 'erledigt', { ...TICKET, schluessel: 'ABC-2' });
      await melden(erster, 'erledigt', TICKET);

      expect(await holen('?von=wissen')).toEqual({
        status: 200,
        json: {
          auftraege: [
            { id: erster, vorgang_id: 'idee-1', faehigkeit: 'anlegen', schluessel: 'ABC-1', url: URL_OK, erledigt_am: ZEIT },
            { id: zweiter, vorgang_id: 'idee-2', faehigkeit: 'anlegen', schluessel: 'ABC-2', url: URL_OK, erledigt_am: ZEIT },
          ],
        },
      });
    });
  });

  it('verlangt genau einen der beiden Parameter, ein aktives Modul und das Recht vorgang_lesen', async () => {
    expect((await holen('')).status).toBe(422);
    expect((await holen('?an=tickets&von=wissen')).status).toBe(422);
    expect((await holen('?an=Kein%20Modul')).status).toBe(400);
    expect((await holen('?an=gibtsnicht')).status).toBe(404);
    expect((await holen('?von=gibtsnicht')).status).toBe(404);
    expect((await holen('?an=tickets', schreiben)).status).toBe(403);
    await deaktivieren(pool, 'tickets');
    await deaktivieren(pool, 'wissen');
    expect((await holen('?an=tickets')).status).toBe(404);
    expect((await holen('?von=wissen')).status).toBe(404);
  });

  describe('POST …/angenommen', () => {
    it('ist wiederholbar und schreibt nur beim ersten Mal ins Protokoll', async () => {
      const id = await anlegen('idee-1');
      const marke = await protokollMarke(pool);

      expect(await melden(id, 'angenommen')).toEqual({ status: 200, json: { id, angenommen: true } });
      expect((await melden(id, 'angenommen')).status).toBe(200);

      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'auftrag_angenommen', akteur: `api_token_${String(schreibenId)}`, ziel: null, einzelheiten: { auftrag_id: Number(id) } }]);
    });

    it.each([
      ['ohne Rumpf und ohne Content-Type', {}, 200, { angenommen: true }, true],
      ['mit Content-Type und leerem Rumpf', { 'content-type': 'application/json' }, 400, { fehler: 'ungueltige_anfrage' }, false],
    ])('%s', async (_name, kopf, status, json, angenommen) => {
      const id = await anlegen('idee-1');

      const antwort = await app.inject({ method: 'POST', url: `${PFAD}/${id}/angenommen?modul=tickets`, headers: { authorization: `Bearer ${schreiben}`, ...kopf } });

      expect(antwort.statusCode).toBe(status);
      expect(antwort.json()).toMatchObject(json);
      expect((await stand(id))?.angenommen).toBe(angenommen);
    });

    it('zurückgezogen und schon erledigt: 409 mit Grund', async () => {
      const weg = await anlegen('idee-1');
      await zurueckziehen(weg);
      const fertig = await angenommener('idee-2');
      await melden(fertig, 'erledigt', TICKET);

      expect(await melden(weg, 'angenommen')).toEqual({ status: 409, json: { fehler: 'zurueckgezogen' } });
      expect(await melden(fertig, 'angenommen')).toEqual({ status: 409, json: { fehler: 'schon_erledigt' } });
    });
  });

  describe('POST …/erledigt', () => {
    it('speichert Schlüssel und Link und protokolliert nur die Nummer', async () => {
      const id = await angenommener();
      const marke = await protokollMarke(pool);

      expect(await melden(id, 'erledigt', TICKET)).toEqual({ status: 200, json: { id, ...TICKET } });

      expect(await stand(id)).toEqual({ angenommen: true, ...TICKET });
      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'auftrag_erledigt', akteur: `api_token_${String(schreibenId)}`, ziel: null, einzelheiten: { auftrag_id: Number(id) } }]);
    });

    it('nicht angenommen, zurückgezogen, schon erledigt: 409 mit Grund, nichts geändert', async () => {
      const offen = await anlegen('idee-1');
      const weg = await anlegen('idee-2');
      await zurueckziehen(weg);
      const fertig = await angenommener('idee-3');
      await melden(fertig, 'erledigt', TICKET);

      expect(await melden(offen, 'erledigt', TICKET)).toEqual({ status: 409, json: { fehler: 'nicht_angenommen' } });
      expect(await melden(weg, 'erledigt', TICKET)).toEqual({ status: 409, json: { fehler: 'zurueckgezogen' } });
      expect(await melden(fertig, 'erledigt', { ...TICKET, schluessel: 'ABC-9' })).toEqual({ status: 409, json: { fehler: 'schon_erledigt' } });
      expect(await stand(offen)).toMatchObject({ schluessel: null });
      expect(await stand(fertig)).toMatchObject({ schluessel: 'ABC-1' });
    });

    it('gleichzeitig zweimal: genau eine Meldung gelingt', async () => {
      const id = await angenommener();

      const antworten = await Promise.all([melden(id, 'erledigt', TICKET), melden(id, 'erledigt', { ...TICKET, schluessel: 'ABC-2' })]);

      expect(antworten.map((antwort) => antwort.status).sort()).toEqual([200, 409]);
    });

    it.each([
      'javascript:alert(1)',
      'http://tickets.example.org/ABC-1',
      'https://fremd.example.com/ABC-1',
      'https://tickets.example.org.fremd.example.com/ABC-1',
      'https://konto:geheim@tickets.example.org/ABC-1',
      'https://tickets.example.org:8443/ABC-1',
      'keine Adresse',
      `https://tickets.example.org/${'ä'.repeat(1900)}`,
    ])('weist die Adresse %s ab: 422, nichts geändert, der Auftrag bleibt offen', async (url) => {
      const id = await angenommener();

      expect(await melden(id, 'erledigt', { ...TICKET, url })).toEqual({ status: 422, json: { fehler: 'url_nicht_erlaubt' } });
      expect(await stand(id)).toMatchObject({ schluessel: null, url: null });
      expect((await holen('?an=tickets')).json).toMatchObject({ auftraege: [{ id }] });
    });

    it('erlaubt eine Subdomain und prüft gegen die Domains beim Klick, nicht gegen den heutigen Block', async () => {
      const id = await angenommener();
      await einspielen(pool, wissenManifest({ domains: ['neu.example.org'] }));

      expect((await melden(id, 'erledigt', { ...TICKET, url: 'https://neu.example.org/ABC-1' })).status).toBe(422);
      expect((await melden(id, 'erledigt', { ...TICKET, url: 'https://eu.tickets.example.org/ABC-1' })).status).toBe(200);
    });

    it('speichert die Adresse in der geprüften Form, ohne U+0000 und Zeilenumbruch', async () => {
      const id = await angenommener();

      expect((await melden(id, 'erledigt', { ...TICKET, url: '\u0000https://tickets.example.org/bro\nwse/ABC-1' })).status).toBe(200);
      expect(await stand(id)).toMatchObject({ url: URL_OK });
    });

    it.each([
      ['ohne Schlüssel', { url: URL_OK }],
      ['mit leerem Schlüssel', { ...TICKET, schluessel: '  ' }],
      ['mit 61 Zeichen', { ...TICKET, schluessel: 'x'.repeat(61) }],
      ['mit U+0000 im Schlüssel', { ...TICKET, schluessel: 'A\u0000B' }],
      ['ohne Adresse', { schluessel: 'ABC-1' }],
      ['mit weiterem Feld', { ...TICKET, titel: 'x' }],
    ])('weist einen Rumpf %s ab: 400', async (_name, rumpf) => {
      const id = await angenommener();

      expect((await melden(id, 'erledigt', rumpf)).status).toBe(400);
      expect(await stand(id)).toMatchObject({ schluessel: null });
    });
  });

  it.each(['angenommen', 'erledigt'] as const)('POST …/%s: unbekannt, fremdes oder inaktives Modul 404, ungültige Nummer 400, ohne modul_schreiben 403', async (schritt) => {
    const id = await anlegen('idee-1');
    const rumpf = schritt === 'erledigt' ? TICKET : undefined;

    expect((await melden('999999', schritt, rumpf)).status).toBe(404);
    expect((await melden(id, schritt, rumpf, 'andere')).status).toBe(404);
    expect((await melden(id, schritt, rumpf, 'wissen')).status).toBe(404);
    expect((await melden('abc', schritt, rumpf)).status).toBe(400);
    expect((await melden(id, schritt, rumpf, 'tickets', lesen)).status).toBe(403);
    await deaktivieren(pool, 'tickets');
    expect((await melden(id, schritt, rumpf)).status).toBe(404);
    expect(await stand(id)).toEqual({ angenommen: false, schluessel: null, url: null });
  });

  it('das Einspielen eines Moduls mit einem Auftrag an ein nicht vorhandenes Modul gelingt', async () => {
    await pool.query('DELETE FROM cockpit.modul');

    await expect(einspielen(pool, wissenManifest())).resolves.toBeUndefined();
  });
});
