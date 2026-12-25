/**
 * Eingriff `erfassen` (COPI-260, E3, Migration 0074) gegen eine echte PostgreSQL: die Tabelle `cockpit.erfassung`
 * (unveränderlich bis auf Übernahme und Verwerfen, nie löschen), das Formular unter `/module/:kennung/erfassen` (Herkunft,
 * signierte Bestätigung, erneute Prüfung, 422 mit erhaltener Eingabe), der Kasten „Erfasst, wird übernommen“ auf der
 * Modulseite (nur eigene offene) und das Verwerfen durch den Betriebs-Admin.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import type { SitzungLesen } from '../src/auth/zwei-faktor-tor.js';
import { apiTokenAnlegen } from '../src/intern/token-speicher.js';
import { BESTAETIGUNG_GUELTIG_MS } from '../src/auth/bestaetigung.js';
import { erfassungUebernehmen } from '../src/module/erfassung.js';
import { modulBlockAusText } from '../src/module/block.js';
import { modulEinspielen, pruefsummeBerechnen } from '../src/module/modul-speicher.js';
import { buildApp } from '../src/server/app.js';
import { darfVerwerfen } from '../src/server/routes/modul-erfassung.js';
import { betreuerDarf, betreuerZugriffeAbraeumen, formular, FORMULAR_KOPF, kontenLoeschen, modulVermieten, protokollMarke, protokollSeit, wieImBetrieb } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;
const MIT_FAKTOR: SitzungLesen = () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true });
const HOST = 'cockpit.example.org';
const HERKUNFT = { host: HOST, origin: `https://${HOST}` };

interface Person {
  readonly id: string;
  readonly name: string;
  readonly rolle: Rolle;
}

const ANNA: Person = { id: 'konto-anna', name: 'Anna Albers', rolle: 'betrieb_mitarbeiter' };
const CARL: Person = { id: 'konto-carl', name: 'Carl Clausen', rolle: 'betrieb_mitarbeiter' };
const BEA: Person = { id: 'konto-bea', name: 'Bea Berger', rolle: 'betriebs_admin' };
const BEN: Person = { id: 'konto-ben', name: 'Ben Betreuer', rolle: 'betreuer' };

const BLOCK_ZEILEN = [
  'kennung: ideen',
  'menuename: "Ideen"',
  'ansicht: liste-detail',
  'view: v_modul_test_erfassung',
  'spalten:',
  '  - { name: titel, label: "Titel" }',
  'rollen: [betriebs_admin, betrieb_mitarbeiter]',
  'eingriffe: [erfassen]',
  'erfassen:',
  '  titel: "Neue Idee <b>"',
  '  knopf: "Idee erfassen"',
  '  felder:',
  '    - { name: titel, label: "Titel", typ: text }',
  '    - { name: beschreibung, label: "Beschreibung", typ: langtext, pflicht: false }',
  '    - { name: bereich, label: "Bereich", typ: auswahl, werte: [technik, vertrieb] }',
];
const BLOCK = [...BLOCK_ZEILEN, ''].join('\n');

const FORM = '/module/ideen/erfassen';

describe.skipIf(!datenbankUrl)('Eingriff erfassen (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let aktuell: Zugang;
  /** Wie weit die Uhr der App vorgeht (abgelaufene Bestätigung). */
  let versatz = 0;

  const als = (person: Person, zusatz: Partial<Zugang> = {}): void => {
    aktuell = { angemeldet: true, zweiterFaktorAktiv: true, benutzerId: person.id, rolle: person.rolle, ...zusatz };
  };

  async function holen(url: string): Promise<{ status: number; html: string }> {
    const antwort = await app.inject({ method: 'GET', url, headers: { host: HOST } });
    return { status: antwort.statusCode, html: antwort.body };
  }

  /** Die versteckten Felder des ersten Formulars, das an `ziel` geht. */
  function versteckte(html: string, ziel: string): Record<string, string> {
    const treffer = html.match(new RegExp(`<form method="post" action="${ziel}"[^>]*>([\\s\\S]*?)</form>`));
    if (treffer === null) {
      throw new Error(`Kein Formular an ${ziel}`);
    }
    return Object.fromEntries([...(treffer[1] ?? '').matchAll(/<input type="hidden" name="([a-z_]+)" value="([^"]*)">/g)].map((feld) => [feld[1] ?? '', feld[2] ?? '']));
  }

  async function senden(url: string, daten: Record<string, string | readonly string[]>, kopf: Record<string, string> = HERKUNFT) {
    const antwort = await app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf }, payload: formular(daten) });
    return { status: antwort.statusCode, ort: antwort.headers.location, html: antwort.body };
  }

  async function erfassen(werte: Record<string, string | readonly string[]>, kopf?: Record<string, string>) {
    const felder = versteckte((await holen(FORM)).html, FORM);
    return senden(FORM, { ...felder, ...werte }, kopf);
  }

  const GUELTIG = { feld_titel: 'Wissensbasis <script>alert(1)</script>', feld_beschreibung: 'Erste Zeile\r\nZweite', feld_bereich: 'technik' };

  async function zeilen(): Promise<{ id: string; modul_kennung: string; werte: Record<string, string>; erfasst_von: string; geloescht_von: string | null }[]> {
    return (await pool.query('SELECT id::text AS id, modul_kennung, werte, erfasst_von, geloescht_von FROM cockpit.erfassung ORDER BY id')).rows;
  }

  async function anlegen(person: Person, titel: string, modul = 'ideen'): Promise<string> {
    const ergebnis = await pool.query<{ id: string }>(`INSERT INTO cockpit.erfassung (modul_kennung, werte, erfasst_von) VALUES ($1, $2::jsonb, $3) RETURNING id::text AS id`, [
      modul,
      JSON.stringify({ titel, bereich: 'technik' }),
      person.id,
    ]);
    return ergebnis.rows[0]?.id ?? '';
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    await pool.query(`
      DROP VIEW IF EXISTS cockpit.v_modul_test_erfassung;
      DROP TABLE IF EXISTS cockpit.erfassung_test_quelle;
      CREATE TABLE cockpit.erfassung_test_quelle (id text PRIMARY KEY, titel text NOT NULL, status text NOT NULL, aktualisiert_am timestamptz NOT NULL DEFAULT now());
      CREATE VIEW cockpit.v_modul_test_erfassung AS SELECT id, titel, status, aktualisiert_am FROM cockpit.erfassung_test_quelle;
    `);
    app = buildApp({ nodeEnv: 'test' }, { pool, jetzt: () => new Date(Date.now() + versatz), sitzungLesen: MIT_FAKTOR, zugangLesen: () => Promise.resolve(aktuell) });
    await app.ready();
  });

  beforeEach(async () => {
    versatz = 0;
    await kontenLoeschen(pool);
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DELETE FROM cockpit.erfassung_test_quelle');
    await pool.query(`INSERT INTO cockpit.erfassung_test_quelle (id, titel, status) VALUES ('erfassen', 'Zeile mit der ID erfassen', 'gruen'), ('1', 'Bestehende Idee', 'gelb')`);
    for (const person of [ANNA, CARL, BEA, BEN]) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, $2, $3, true, $4)`, [person.id, person.name, `${person.id}@example.org`, person.rolle]);
    }
    const eingespielt = await modulEinspielen(pool, { rohtext: BLOCK, akteur: 'konsole' });
    if (!eingespielt.ok) {
      throw new Error(eingespielt.grund);
    }
    als(ANNA);
  });

  afterAll(async () => {
    await app.close();
    await kontenLoeschen(pool);
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_test_erfassung; DROP TABLE IF EXISTS cockpit.erfassung_test_quelle;');
    await pool.end();
  });

  describe('die Tabelle (Migration 0074)', () => {
    it('ändert Werte nie; Übernahme und Verwerfen nur einmal; löscht nie', async () => {
      const id = await anlegen(ANNA, 'Idee');

      await expect(pool.query(`UPDATE cockpit.erfassung SET werte = '{}'::jsonb WHERE id = $1`, [id])).rejects.toThrow(/erfassung_unveraenderlich/);
      await expect(pool.query(`UPDATE cockpit.erfassung SET erfasst_von = $2 WHERE id = $1`, [id, CARL.id])).rejects.toThrow(/erfassung_unveraenderlich/);
      await pool.query(`UPDATE cockpit.erfassung SET uebernommen_am = now(), vorgang_id = 'idee-1' WHERE id = $1`, [id]);
      await expect(pool.query(`UPDATE cockpit.erfassung SET vorgang_id = 'idee-2' WHERE id = $1`, [id])).rejects.toThrow(/erfassung_unveraenderlich/);
      const verworfen = await anlegen(ANNA, 'Zweite Idee');
      await pool.query(`UPDATE cockpit.erfassung SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1`, [verworfen, BEA.id]);
      await expect(pool.query(`UPDATE cockpit.erfassung SET geloescht_von = $2 WHERE id = $1`, [verworfen, ANNA.id])).rejects.toThrow(/erfassung_unveraenderlich/);
      await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.erfassung')).rejects.toThrow(/nie_loeschen/);
    });

    it('eine verworfene Erfassung ist nicht übernehmbar, eine übernommene nicht verwerfbar', async () => {
      const verworfen = await anlegen(ANNA, 'Verworfen');
      await pool.query(`UPDATE cockpit.erfassung SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1`, [verworfen, BEA.id]);
      const uebernommen = await anlegen(ANNA, 'Übernommen');
      await pool.query(`UPDATE cockpit.erfassung SET uebernommen_am = now(), vorgang_id = 'idee-1' WHERE id = $1`, [uebernommen]);

      await expect(pool.query(`UPDATE cockpit.erfassung SET uebernommen_am = now(), vorgang_id = 'idee-2' WHERE id = $1`, [verworfen])).rejects.toThrow(/erfassung_unveraenderlich/);
      await expect(pool.query(`UPDATE cockpit.erfassung SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1`, [uebernommen, BEA.id])).rejects.toThrow(/erfassung_unveraenderlich/);
      expect((await pool.query('SELECT id::text AS id, uebernommen_am IS NOT NULL AS uebernommen, geloescht_am IS NOT NULL AS verworfen FROM cockpit.erfassung ORDER BY id')).rows).toEqual([
        { id: verworfen, uebernommen: false, verworfen: true },
        { id: uebernommen, uebernommen: true, verworfen: false },
      ]);
    });

    it('verlangt ein Objekt als Werte und Übernahme wie Verwerfen vollständig', async () => {
      await expect(pool.query(`INSERT INTO cockpit.erfassung (modul_kennung, werte, erfasst_von) VALUES ('ideen', '[]'::jsonb, $1)`, [ANNA.id])).rejects.toMatchObject({ constraint: 'erfassung_werte_objekt' });
      const id = await anlegen(ANNA, 'Idee');
      await expect(pool.query(`UPDATE cockpit.erfassung SET uebernommen_am = now() WHERE id = $1`, [id])).rejects.toMatchObject({ constraint: 'erfassung_uebernahme_vollstaendig' });
      await expect(pool.query(`UPDATE cockpit.erfassung SET geloescht_am = now() WHERE id = $1`, [id])).rejects.toMatchObject({ constraint: 'erfassung_verworfen_vollstaendig' });
    });
  });

  describe('ruhendes Modul (COPI-261)', () => {
    it('erfasst und verwirft nichts, zeigt die offenen Erfassungen weiter', async () => {
      const id = await anlegen(BEA, 'Offene Idee');
      const felder = versteckte((await holen(FORM)).html, FORM);
      await modulVermieten(pool, 'ideen', 20);
      als(BEA);

      expect((await holen(FORM)).status).toBe(403);
      expect((await senden(FORM, { ...felder, ...GUELTIG })).status).toBe(403);
      const verwerfen = await senden(`/module/ideen/erfassungen/${id}/verwerfen`, {});
      expect(verwerfen.status).toBe(403);
      expect(verwerfen.html).toContain('Die Mietzeit dieses Moduls ist am ');
      expect(await zeilen()).toEqual([expect.objectContaining({ id, geloescht_von: null })]);
      const { html } = await holen('/module/ideen');
      expect(html).toContain('Offene Idee');
      expect(html).not.toContain('Idee erfassen<');
      expect(html).not.toContain('/verwerfen');
      // Der Agent liefert weiter: er darf die offene Erfassung übernehmen.
      const { token } = await apiTokenAnlegen(pool, { name: 'ideen-agent', scopes: ['modul_schreiben'] });
      const agent = await app.inject({ method: 'POST', url: `/intern/vorgaenge/erfassungen/${id}/uebernommen?modul=ideen`, headers: { authorization: `Bearer ${token}` }, payload: { vorgang_id: 'idee-9' } });
      expect(agent.statusCode).toBe(200);
      expect((await pool.query('SELECT vorgang_id FROM cockpit.erfassung WHERE id = $1', [id])).rows).toEqual([{ vorgang_id: 'idee-9' }]);
    });
  });

  describe('das Formular', () => {
    it('zeigt unter /module/ideen/erfassen das Formular, nicht die Zeile mit der ID „erfassen“', async () => {
      const { status, html } = await holen(FORM);

      expect(status).toBe(200);
      expect(html).toContain('Neue Idee &lt;b&gt;');
      expect(html).not.toContain('Zeile mit der ID erfassen');
      expect(html).toMatch(/<input[^>]*name="feld_titel"[^>]*required/);
      expect(html).toMatch(/<textarea[^>]*name="feld_beschreibung"/);
      expect(html).toMatch(/<select[^>]*name="feld_bereich"[^>]*>[\s\S]*<option value="technik">technik<\/option>/);
      expect(Object.keys(versteckte(html, FORM)).sort()).toEqual(['bis', 'token']);
    });

    it('legt eine Erfassung an: 303 zur Modulseite, nur deklarierte Felder, im Protokoll nur die Nummer', async () => {
      const marke = await protokollMarke(pool);

      const antwort = await erfassen(GUELTIG);

      expect(antwort).toMatchObject({ status: 303, ort: '/module/ideen' });
      const gespeichert = await zeilen();
      expect(gespeichert).toEqual([
        { id: expect.any(String) as string, modul_kennung: 'ideen', werte: { titel: 'Wissensbasis <script>alert(1)</script>', beschreibung: 'Erste Zeile\nZweite', bereich: 'technik' }, erfasst_von: ANNA.id, geloescht_von: null },
      ]);
      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'erfassung_angelegt', akteur: ANNA.id, ziel: null, einzelheiten: { erfassung_id: Number(gespeichert[0]?.id) } }]);
    });

    it.each([
      ['ein unbekanntes Feld', { feld_geheim: 'x' }, 'Das Formular enthielt Felder, die dieses Modul nicht kennt.'],
      ['ein fehlendes Pflichtfeld', { feld_titel: '   ' }, 'Bitte füllen Sie „Titel“ aus.'],
      ['ein Wert außerhalb der Auswahl', { feld_bereich: 'marketing' }, '„Bereich“ enthält einen ungültigen Wert.'],
      ['U+0000 im Text', { feld_titel: 'a\u0000b' }, '„Titel“ enthält einen ungültigen Wert.'],
      ['ein zu langer Titel', { feld_titel: 'x'.repeat(201) }, '„Titel“ ist zu lang (höchstens 200 Zeichen).'],
    ])('weist %s ab: 422, nichts gespeichert, Hinweis und erhaltene Eingabe maskiert', async (_name, aenderung, hinweis) => {
      const marke = await protokollMarke(pool);

      const antwort = await erfassen({ ...GUELTIG, ...aenderung });

      expect(antwort.status).toBe(422);
      expect(await zeilen()).toEqual([]);
      expect(await protokollSeit(pool, marke)).toEqual([]);
      expect(antwort.html).toContain(hinweis);
      expect(antwort.html).not.toContain('<script>alert(1)');
      expect(antwort.html).toContain('Erste Zeile\nZweite</textarea>');
      expect(Object.keys(versteckte(antwort.html, FORM)).sort()).toEqual(['bis', 'token']);
    });

    it('zeigt den Titel einer abgelehnten Eingabe maskiert im Feld', async () => {
      const antwort = await erfassen({ ...GUELTIG, feld_bereich: 'marketing' });

      expect(antwort.html).toContain('value="Wissensbasis &lt;script&gt;alert(1)&lt;/script&gt;"');
    });

    it('ohne Herkunft: 403, nichts gespeichert', async () => {
      const antwort = await erfassen(GUELTIG, { host: HOST });

      expect(antwort.status).toBe(403);
      expect(await zeilen()).toEqual([]);
    });

    /** Abgelaufen oder ungültig: 422, die Eingabe bleibt maskiert erhalten, eine frische Bestätigung, nichts gespeichert. */
    async function eingabeErhalten(antwort: { status: number; html: string }, marke: number): Promise<void> {
      expect(antwort.status).toBe(422);
      expect(await zeilen()).toEqual([]);
      expect(await protokollSeit(pool, marke)).toEqual([]);
      expect(antwort.html).toContain('Die Seite war zu lange geöffnet. Es wurde nichts gespeichert');
      expect(antwort.html).toContain('value="Wissensbasis &lt;script&gt;alert(1)&lt;/script&gt;"');
      expect(antwort.html).not.toContain('<script>alert(1)');
      expect(antwort.html).toContain('Erste Zeile\nZweite</textarea>');
      expect(antwort.html).toContain('<option value="technik" selected');
      expect(antwort.html).not.toContain('class="feld-fehler"');
      const frisch = versteckte(antwort.html, FORM);
      expect(Object.keys(frisch).sort()).toEqual(['bis', 'token']);
      expect((await senden(FORM, { ...frisch, ...GUELTIG })).status).toBe(303);
      expect(await zeilen()).toHaveLength(1);
    }

    it('mit abgelaufener Bestätigung: 422 mit erhaltener Eingabe, nichts gespeichert; neu abgesendet gespeichert', async () => {
      const felder = versteckte((await holen(FORM)).html, FORM);
      versatz = BESTAETIGUNG_GUELTIG_MS + 60_000;
      const marke = await protokollMarke(pool);

      await eingabeErhalten(await senden(FORM, { ...felder, ...GUELTIG }), marke);
    });

    it('mit gefälschter Bestätigung: 422 mit erhaltener Eingabe, nichts gespeichert', async () => {
      const marke = await protokollMarke(pool);

      await eingabeErhalten(await senden(FORM, { ...GUELTIG, bis: '1', token: 'falsch' }), marke);
    });

    it('eine Bestätigung gilt nur für das Konto, für das sie ausgestellt wurde', async () => {
      const felder = versteckte((await holen(FORM)).html, FORM);
      als(CARL);

      expect((await senden(FORM, { ...felder, ...GUELTIG })).status).toBe(422);
      expect(await zeilen()).toEqual([]);
    });

    it('ein Modul ohne den Eingriff: 404 für Formular und Absenden', async () => {
      await pool.query('DELETE FROM cockpit.modul');
      const ohne = BLOCK_ZEILEN.slice(0, 7).concat('eingriffe: []', '').join('\n');
      const eingespielt = await modulEinspielen(pool, { rohtext: ohne, akteur: 'konsole' });
      expect(eingespielt.ok).toBe(true);

      expect((await holen(FORM)).status).toBe(404);
      expect((await senden(FORM, { ...GUELTIG, bis: '1', token: 'x' })).status).toBe(404);
    });
  });

  describe('der Kasten „Erfasst, wird übernommen“', () => {
    it('zeigt nur die eigenen offenen Erfassungen, maskiert, mit dem Knopf zum Formular', async () => {
      await erfassen(GUELTIG);
      await anlegen(CARL, 'Idee von Carl');

      const { html } = await holen('/module/ideen');

      expect(html).toContain('Erfasst, wird übernommen');
      expect(html).toContain('Wissensbasis &lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).not.toContain('Idee von Carl');
      expect(html).toMatch(/<a href="\/module\/ideen\/erfassen" class="knopf[^"]*">Idee erfassen<\/a>/);
    });

    it('nach der Quittung des Agenten verschwindet der Eintrag', async () => {
      await erfassen(GUELTIG);
      const id = (await zeilen())[0]?.id ?? '';

      expect(await erfassungUebernehmen(pool, { modul: 'ideen', id, vorgangId: 'idee-7', akteur: 'api_token_1' })).toBe('ok');

      expect((await holen('/module/ideen')).html).not.toContain('Wissensbasis');
    });
  });

  describe('Verwerfen', () => {
    it('kann ein Mitarbeiter nicht: 403, nichts geändert, auch nicht die eigene', async () => {
      const id = await anlegen(ANNA, 'Idee');
      als(BEA);
      const felder = versteckte((await holen('/module/ideen')).html, `/module/ideen/erfassungen/${id}/verwerfen`);
      als(ANNA);

      expect((await holen('/module/ideen')).html).not.toContain('/verwerfen');
      expect((await senden(`/module/ideen/erfassungen/${id}/verwerfen`, felder)).status).toBe(403);
      expect((await zeilen())[0]?.geloescht_von).toBeNull();
    });

    it('sieht der Betriebs-Admin für alle offenen Erfassungen; Verwerfen markiert und protokolliert', async () => {
      const id = await anlegen(ANNA, 'Idee von Anna');
      als(BEA);
      const { html } = await holen('/module/ideen');
      expect(html).toContain('Idee von Anna');
      const felder = versteckte(html, `/module/ideen/erfassungen/${id}/verwerfen`);
      const marke = await protokollMarke(pool);

      expect(await senden(`/module/ideen/erfassungen/${id}/verwerfen`, felder)).toMatchObject({ status: 303, ort: '/module/ideen' });

      expect((await zeilen())[0]?.geloescht_von).toBe(BEA.id);
      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'erfassung_verworfen', akteur: BEA.id, ziel: null, einzelheiten: { erfassung_id: Number(id) } }]);
      expect((await holen('/module/ideen')).html).not.toContain('Idee von Anna');
      als(ANNA);
      expect((await holen('/module/ideen')).html).not.toContain('Idee von Anna');
    });

    it('eine fremde Modul-Erfassung oder ein zweites Verwerfen ändert nichts', async () => {
      const id = await anlegen(ANNA, 'Idee');
      als(BEA);
      const felder = versteckte((await holen('/module/ideen')).html, `/module/ideen/erfassungen/${id}/verwerfen`);
      await senden(`/module/ideen/erfassungen/${id}/verwerfen`, felder);
      const marke = await protokollMarke(pool);

      expect((await senden(`/module/ideen/erfassungen/${id}/verwerfen`, felder)).status).toBe(303);
      expect(await protokollSeit(pool, marke)).toEqual([]);
      expect((await senden('/module/ideen/erfassungen/abc/verwerfen', felder)).status).toBe(404);
    });

    it('mit abgelaufener Bestätigung: nichts verworfen, die Modulseite sagt es', async () => {
      const id = await anlegen(ANNA, 'Idee');
      als(BEA);
      const felder = versteckte((await holen('/module/ideen')).html, `/module/ideen/erfassungen/${id}/verwerfen`);
      versatz = BESTAETIGUNG_GUELTIG_MS + 60_000;
      const marke = await protokollMarke(pool);

      const antwort = await senden(`/module/ideen/erfassungen/${id}/verwerfen`, felder);

      expect(antwort).toMatchObject({ status: 303, ort: '/module/ideen?hinweis=abgelaufen' });
      expect((await zeilen())[0]?.geloescht_von).toBeNull();
      expect(await protokollSeit(pool, marke)).toEqual([]);
      const seite = (await holen('/module/ideen?hinweis=abgelaufen')).html;
      expect(seite).toContain('Die Seite war zu lange geöffnet. Es wurde nichts verworfen');
      expect((await holen('/module/ideen')).html).not.toContain('Die Seite war zu lange geöffnet');
    });
  });

  describe('Betreuer (Fachmodul, Freigabe durch den Betriebs-Admin)', () => {
    const VERWERFEN = (id: string): string => `/module/ideen/erfassungen/${id}/verwerfen`;

    /** Die Felder zum Verwerfen, wie sie der Betriebs-Admin bekommt (der Betreuer selbst sieht sie nicht). */
    async function verwerfenFelder(id: string): Promise<Record<string, string>> {
      const vorher = aktuell;
      als(BEA);
      const felder = versteckte((await holen('/module/ideen')).html, VERWERFEN(id));
      aktuell = vorher;
      return felder;
    }

    it('mit Freigabe „lesen“: kein Knopf, kein Kasten der anderen; Formular, Absenden und Verwerfen 403, nichts geändert', async () => {
      await betreuerDarf(pool, 'ideen', 'lesen');
      const id = await anlegen(ANNA, 'Idee von Anna');
      const felder = await verwerfenFelder(id);
      als(BEN);
      const marke = await protokollMarke(pool);

      const seite = await holen('/module/ideen');
      expect(seite.status).toBe(200);
      expect(seite.html).not.toContain('Idee erfassen</a>');
      expect(seite.html).not.toContain('Offene Erfassungen anderer');
      expect(seite.html).not.toContain('Idee von Anna');
      expect((await holen(FORM)).status).toBe(403);
      expect((await senden(FORM, { ...GUELTIG, bis: '1', token: 'x' })).status).toBe(403);
      expect((await senden(VERWERFEN(id), felder)).status).toBe(403);
      expect(await zeilen()).toEqual([expect.objectContaining({ id, erfasst_von: ANNA.id, geloescht_von: null })]);
      expect(await protokollSeit(pool, marke)).toEqual([]);
    });

    it('mit Freigabe „entscheiden“: erfasst, aber verwirft nicht', async () => {
      await betreuerDarf(pool, 'ideen', 'entscheiden');
      const id = await anlegen(ANNA, 'Idee von Anna');
      const felder = await verwerfenFelder(id);
      als(BEN);

      expect((await holen('/module/ideen')).html).toContain('Idee erfassen</a>');
      expect((await erfassen(GUELTIG)).status).toBe(303);
      expect((await zeilen()).map((zeile) => zeile.erfasst_von)).toEqual([ANNA.id, BEN.id]);
      expect((await holen('/module/ideen')).html).not.toContain('Offene Erfassungen anderer');
      expect((await senden(VERWERFEN(id), felder)).status).toBe(403);
      expect((await zeilen())[0]?.geloescht_von).toBeNull();
    });

    it('darfVerwerfen: der vertretende Betreuer und der Betreuer der Betreiber-Instanz, sonst kein Betreuer', () => {
      const betreuer: Zugang = { angemeldet: true, zweiterFaktorAktiv: true, benutzerId: BEN.id, rolle: 'betreuer' };

      expect(darfVerwerfen(betreuer)).toBe(false);
      expect(darfVerwerfen({ ...betreuer, vertretungBis: new Date(Date.now() + 3_600_000) })).toBe(true);
      expect(darfVerwerfen({ ...betreuer, betreiberInstanz: true })).toBe(true);
      expect(darfVerwerfen({ ...betreuer, rolle: 'betrieb_mitarbeiter' })).toBe(false);
    });

    it('der vertretende Betreuer verwirft nur, wenn er im Modul auch handeln darf', async () => {
      const id = await anlegen(ANNA, 'Idee von Anna');
      const felder = await verwerfenFelder(id);
      const vertretung = { vertretungBis: new Date(Date.now() + 3_600_000) };

      await betreuerDarf(pool, 'ideen', 'lesen');
      als(BEN, vertretung);
      expect((await holen('/module/ideen')).html).not.toContain('Offene Erfassungen anderer');
      expect((await senden(VERWERFEN(id), felder)).status).toBe(403);
      expect((await zeilen())[0]?.geloescht_von).toBeNull();

      await betreuerDarf(pool, 'ideen', 'entscheiden');
      const html = (await holen('/module/ideen')).html;
      expect(html).toContain('Offene Erfassungen anderer');
      expect(html).toContain('Idee von Anna');
      expect((await senden(VERWERFEN(id), versteckte(html, VERWERFEN(id))))).toMatchObject({ status: 303, ort: '/module/ideen' });
      expect((await zeilen())[0]?.geloescht_von).toBe(BEN.id);
    });

    it('der Betreuer der Betreiber-Instanz verwirft mit Freigabe „entscheiden“', async () => {
      await betreuerDarf(pool, 'ideen', 'entscheiden');
      const id = await anlegen(ANNA, 'Idee von Anna');
      als(BEN, { betreiberInstanz: true });

      const html = (await holen('/module/ideen')).html;
      expect(html).toContain('Offene Erfassungen anderer');
      expect(await senden(VERWERFEN(id), versteckte(html, VERWERFEN(id)))).toMatchObject({ status: 303, ort: '/module/ideen' });
      expect((await zeilen())[0]?.geloescht_von).toBe(BEN.id);
    });
  });

  describe('erfassen.recht (E4)', () => {
    beforeEach(async () => {
      await pool.query('DELETE FROM cockpit.modul');
      const text = [...BLOCK_ZEILEN.slice(0, 11), '  recht: ideen_erfassen', ...BLOCK_ZEILEN.slice(11), ''].join('\n');
      const geprueft = modulBlockAusText(text);
      if (!geprueft.ok) {
        throw new Error(geprueft.grund);
      }
      await pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit) VALUES ('ideen', 1, $1::jsonb, $2, $3, 'test', true, now())`,
        [JSON.stringify(geprueft.block), text, pruefsummeBerechnen(text)],
      );
    });

    it('ohne das Recht: kein Knopf, Formular und Absenden 403, nichts gespeichert', async () => {
      als(ANNA, { modulRechte: new Set() });

      expect((await holen('/module/ideen')).html).not.toContain('Idee erfassen</a>');
      expect((await holen(FORM)).status).toBe(403);
      expect((await senden(FORM, { ...GUELTIG, bis: '1', token: 'x' })).status).toBe(403);
      expect(await zeilen()).toEqual([]);
    });

    it('mit dem Recht aus einer eigenen Rolle: erfasst', async () => {
      als(ANNA, { modulRechte: new Set(['ideen.ideen_erfassen']) });

      expect((await erfassen(GUELTIG)).status).toBe(303);
      expect(await zeilen()).toHaveLength(1);
    });
  });
});
