/**
 * Begründung an Entscheidungen und Verlauf der Detailseite (COPI-260, Migration 0073) gegen eine echte PostgreSQL, mit
 * dem Beispiel-Modul Auswahl. Der Block bekommt hier `begruendung: moeglich` an „Vormerken" und `pflicht` an „Passt
 * nicht"; „Erledigt" bleibt ohne Begründung.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ModulMitAnsicht } from '../src/module/modul-speicher.js';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import type { SitzungLesen } from '../src/auth/zwei-faktor-tor.js';
import { apiTokenAnlegen } from '../src/intern/token-speicher.js';
import { entscheidungsVerlauf } from '../src/module/entscheidung.js';
import { aktiveModule, modulEinspielen } from '../src/module/modul-speicher.js';
import { buildApp } from '../src/server/app.js';
import { registerModulEntscheidungRoutes } from '../src/server/routes/modul-entscheidung.js';
import { detailPfad, type VorgangAktionPruefen } from '../src/server/routes/modul-ziel.js';
import { fachMigrationenEinspielen } from '../scripts/dev/fach-migrationen.js';
import { formular, FORMULAR_KOPF, kontenLoeschen, protokollMarke, protokollSeit, sperrenLeeren, wieImBetrieb, betreuerDarf } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;
const VIEW_SQL = readFileSync('docs/demo/v_modul_auswahl.sql', 'utf8');
const BLOCK_YAML = readFileSync('docs/demo/auswahl.cockpit.yaml', 'utf8')
  .replace('kurz: "Vorgemerkt", primaer: true }', 'kurz: "Vorgemerkt", primaer: true, begruendung: moeglich }')
  .replace('kurz: "Passt nicht", wenn:', 'kurz: "Passt nicht", begruendung: pflicht, wenn:');
const MIT_FAKTOR: SitzungLesen = () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true });
const HOST = 'cockpit.example.org';
const HERKUNFT = { host: HOST, origin: `https://${HOST}` };

interface Person {
  readonly id: string;
  readonly name: string;
  readonly rolle: Rolle;
}

const BEN: Person = { id: 'konto-ben', name: 'Ben Beispiel', rolle: 'betreuer' };
const ZU_LANG = 'x'.repeat(2001);

describe.skipIf(!datenbankUrl)('Begründung und Verlauf (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let vorgang: string;
  let lesen: string;

  const detail = (): string => `/module/auswahl/${vorgang}`;

  async function seite(): Promise<{ status: number; html: string }> {
    const antwort = await app.inject({ method: 'GET', url: detail(), headers: { host: HOST } });
    return { status: antwort.statusCode, html: antwort.body };
  }

  /** Alle versteckten Felder des Formulars, das `entscheiden` mit einem Textfeld `begruendung` sendet (gemeinsames Feld). */
  async function begruendungsFormular(): Promise<Record<string, string>> {
    const { html } = await seite();
    const treffer = [...html.matchAll(new RegExp(`<form method="post" action="${detail()}/entscheiden">([\\s\\S]*?)</form>`, 'g'))].find((form) => (form[1] ?? '').includes('name="begruendung"'));
    if (treffer === undefined) {
      throw new Error('Kein Formular mit Begründungsfeld');
    }
    return Object.fromEntries([...(treffer[1] ?? '').matchAll(/<input type="hidden" name="([a-z_]+)" value="([^"]*)">/g)].map((feld) => [feld[1] ?? '', feld[2] ?? '']));
  }

  /** Das einzelne Formular einer Option ohne Begründungsfeld („Erledigt"). */
  async function einzelFormular(wert: string): Promise<Record<string, string>> {
    const { html } = await seite();
    for (const treffer of html.matchAll(new RegExp(`<form method="post" action="${detail()}/(?:entscheiden|entscheidung-zuruecknehmen)">([\\s\\S]*?)</form>`, 'g'))) {
      const werte = Object.fromEntries([...(treffer[1] ?? '').matchAll(/<input type="hidden" name="([a-z_]+)" value="([^"]*)">/g)].map((feld) => [feld[1] ?? '', feld[2] ?? '']));
      if (werte.wert === wert) {
        return werte;
      }
    }
    throw new Error(`Kein Formular ${wert}`);
  }

  async function zuruecknehmenFelder(): Promise<Record<string, string>> {
    const { html } = await seite();
    const treffer = html.match(new RegExp(`<form method="post" action="${detail()}/entscheidung-zuruecknehmen">([\\s\\S]*?)</form>`));
    return Object.fromEntries([...(treffer?.[1] ?? '').matchAll(/<input type="hidden" name="([a-z_]+)" value="([^"]*)">/g)].map((feld) => [feld[1] ?? '', feld[2] ?? '']));
  }

  async function entscheiden(wert: string, begruendung: string | undefined, felder?: Record<string, string>) {
    const form = felder ?? (await begruendungsFormular());
    const daten: Record<string, string> = { ...form, wert };
    if (begruendung !== undefined) {
      daten.begruendung = begruendung;
    }
    const antwort = await app.inject({ method: 'POST', url: `${detail()}/entscheiden`, headers: { ...FORMULAR_KOPF, ...HERKUNFT }, payload: formular(daten) });
    return { status: antwort.statusCode, ort: antwort.headers.location, html: antwort.body };
  }

  async function begruendungen(): Promise<{ wert: string; text: string }[]> {
    return (
      await pool.query<{ wert: string; text: string }>(
        'SELECT e.wert, b.text FROM cockpit.entscheidung_begruendung b JOIN cockpit.entscheidung e ON e.id = b.entscheidung_id ORDER BY e.id',
      )
    ).rows;
  }

  async function anzahlEntscheidungen(): Promise<number> {
    return (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM cockpit.entscheidung')).rows[0]?.n ?? -1;
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_auswahl');
    await pool.query('DROP SCHEMA IF EXISTS auswahl CASCADE');
    await fachMigrationenEinspielen(pool, 'docs/demo/fach/auswahl', 'test');
    await pool.query(VIEW_SQL);
    const basis = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle: BEN.rolle, zweiterFaktorAktiv: true, benutzerId: BEN.id });
    app = buildApp({ nodeEnv: 'test' }, { pool, jetzt: () => new Date(), sitzungLesen: MIT_FAKTOR, zugangLesen: basis });
    await app.ready();
  });

  beforeEach(async () => {
    await sperrenLeeren(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('TRUNCATE auswahl.schritt, auswahl.treffer RESTART IDENTITY');
    await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, $2, $3, true, $4)`, [BEN.id, BEN.name, `${BEN.id}@example.org`, BEN.rolle]);
    const eingespielt = await modulEinspielen(pool, { rohtext: BLOCK_YAML, akteur: 'konsole' });
    await betreuerDarf(pool, 'auswahl');
    if (!eingespielt.ok) {
      throw new Error(eingespielt.grund);
    }
    vorgang =
      (
        await pool.query<{ id: string }>(
          `INSERT INTO auswahl.treffer (url, plattform, titel, quelle) VALUES ('https://portal-a.example.com/vorschlag/1', 'portal-a', 'Beispiel-Vorschlag', 'manuell') RETURNING id::text`,
        )
      ).rows[0]?.id ?? '';
    lesen = (await apiTokenAnlegen(pool, { name: 'assistent-auswahl', scopes: ['vorgang_lesen'] })).token;
  });

  afterAll(async () => {
    await app.close();
    await sperrenLeeren(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_auswahl');
    await pool.query('DROP SCHEMA IF EXISTS auswahl CASCADE');
    await pool.end();
  });

  describe('die Tabelle (Migration 0073)', () => {
    it('hält 1 bis 2000 Zeichen, ändert nichts und löscht nie', async () => {
      const id = (
        await pool.query<{ id: number }>(`INSERT INTO cockpit.entscheidung (modul_kennung, vorgang_id, wert, entschieden_von) VALUES ('auswahl', '1', 'passt_nicht', $1) RETURNING id::int AS id`, [BEN.id])
      ).rows[0]?.id;
      for (const text of ['', '   ', ZU_LANG]) {
        await expect(pool.query('INSERT INTO cockpit.entscheidung_begruendung (entscheidung_id, text) VALUES ($1, $2)', [id, text])).rejects.toMatchObject({ constraint: 'entscheidung_begruendung_laenge' });
      }
      await pool.query('INSERT INTO cockpit.entscheidung_begruendung (entscheidung_id, text) VALUES ($1, $2)', [id, 'x'.repeat(2000)]);
      await expect(pool.query('INSERT INTO cockpit.entscheidung_begruendung (entscheidung_id, text) VALUES ($1, $2)', [id, 'zweite'])).rejects.toMatchObject({ code: '23505' });
      await expect(pool.query(`UPDATE cockpit.entscheidung_begruendung SET text = 'anders'`)).rejects.toThrow(/entscheidung_begruendung_unveraenderlich/);
      await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.entscheidung_begruendung')).rejects.toThrow(/nie_loeschen/);
    });
  });

  describe('die Karte', () => {
    it('zeigt ein gemeinsames Textfeld für die Optionen mit Begründung, „Erledigt" bleibt ein eigenes Formular ohne Feld', async () => {
      const { html } = await seite();
      expect(html.match(/name="begruendung"/g)).toHaveLength(1);
      const felder = await begruendungsFormular();
      expect(Object.keys(felder).sort()).toEqual(['bis_interessant', 'bis_passt_nicht', 'erwartet', 'token_interessant', 'token_passt_nicht']);
      expect(html).toContain('Vormerken – Entwurf erstellen</button>');
      expect(html).toContain('Passt nicht</button>');
      expect(await einzelFormular('beworben')).toMatchObject({ wert: 'beworben', erwartet: 'offen' });
    });
  });

  describe('entscheiden mit Begründung', () => {
    it('speichert die gekürzte Begründung mit der Entscheidung und schreibt sie nicht ins Protokoll', async () => {
      const marke = await protokollMarke(pool);

      const antwort = await entscheiden('passt_nicht', '  Zu weit weg.\r\nUnd zu teuer.  ');

      expect(antwort).toMatchObject({ status: 303, ort: detail() });
      expect(await begruendungen()).toEqual([{ wert: 'passt_nicht', text: 'Zu weit weg.\nUnd zu teuer.' }]);
      const eintraege = await protokollSeit(pool, marke);
      expect(eintraege.map((eintrag) => eintrag.art)).toEqual(['entscheidung_getroffen']);
      expect(JSON.stringify(eintraege)).not.toContain('zu weit weg');
    });

    it('lässt bei „möglich" eine leere Begründung zu und legt dann keine Zeile an', async () => {
      expect(await entscheiden('interessant', '   ')).toMatchObject({ status: 303 });
      expect(await anzahlEntscheidungen()).toBe(1);
      expect(await begruendungen()).toEqual([]);
    });

    it('speichert eine Begründung mit Tabulatoren (eingefügter Text aus Mail oder Tabelle)', async () => {
      expect(await entscheiden('passt_nicht', 'Ort\tWien\nPreis\tzu hoch')).toMatchObject({ status: 303 });
      expect(await begruendungen()).toEqual([{ wert: 'passt_nicht', text: 'Ort\tWien\nPreis\tzu hoch' }]);
    });

    it('speichert bei „möglich" einen angegebenen Text', async () => {
      await entscheiden('interessant', 'Passt zum Profil.');
      expect(await begruendungen()).toEqual([{ wert: 'interessant', text: 'Passt zum Profil.' }]);
    });

    it('ignoriert eine Begründung an einer Option ohne Begründung', async () => {
      const antwort = await entscheiden('beworben', 'wird nicht gespeichert', await einzelFormular('beworben'));
      expect(antwort.status).toBe(303);
      expect(await anzahlEntscheidungen()).toBe(1);
      expect(await begruendungen()).toEqual([]);
    });

    it.each([
      ['leer', ''],
      ['nur Leerzeichen', '  \n\t  '],
      ['2001 Zeichen', ZU_LANG],
    ])('weist bei Pflicht %s ab: 422, nichts gespeichert, Formular mit Hinweis und erhaltener Eingabe', async (_name, text) => {
      const marke = await protokollMarke(pool);

      const antwort = await entscheiden('passt_nicht', text);

      expect(antwort.status).toBe(422);
      expect(await anzahlEntscheidungen()).toBe(0);
      expect(await begruendungen()).toEqual([]);
      expect(await protokollSeit(pool, marke)).toEqual([]);
      expect(antwort.html).toContain(text === ZU_LANG ? 'Die Begründung ist zu lang' : 'Bitte begründen Sie die Entscheidung');
      expect(antwort.html).toMatch(new RegExp(`<textarea[^>]*name="begruendung"[^>]*>\\n${text.replace(/\n/g, '\\n').replace(/\t/g, '\\t')}</textarea>`));
      expect(antwort.html).toContain('Passt nicht</button>');
    });

    it.each([
      ['U+0000', 'Zu weit\u0000 weg.'],
      ['ein Steuerzeichen', 'Zu weit\u0007 weg.'],
      ['ein Bidi-Steuerzeichen', 'Zu weit \u202Egew uz.'],
      ['ein unsichtbares Zeichen', 'Zu\u200B weit weg.'],
    ])('weist eine Begründung mit %s ab: 422 statt 500, nichts gespeichert, Eingabe erhalten (ohne U+0000)', async (_name, text) => {
      const marke = await protokollMarke(pool);

      const antwort = await entscheiden('passt_nicht', text);

      expect(antwort.status).toBe(422);
      expect(await anzahlEntscheidungen()).toBe(0);
      expect(await protokollSeit(pool, marke)).toEqual([]);
      expect(antwort.html).toContain('Die Begründung enthält ungültige Zeichen');
      expect(antwort.html).toContain('Zu');
      expect(antwort.html).not.toContain('\u0000');
    });

    it('weist bei „möglich" einen zu langen Text ab', async () => {
      expect((await entscheiden('interessant', ZU_LANG)).status).toBe(422);
      expect(await anzahlEntscheidungen()).toBe(0);
    });

    it('maskiert die erhaltene Eingabe im Formular', async () => {
      const antwort = await entscheiden('passt_nicht', `<script>alert(1)</script>${ZU_LANG}`);
      expect(antwort.status).toBe(422);
      expect(antwort.html).not.toContain('<script>alert(1)');
      expect(antwort.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;xxxx');
    });

    it('akzeptiert das Formular nach dem Hinweis: die neuen Felder gelten', async () => {
      await entscheiden('passt_nicht', '');
      expect((await entscheiden('passt_nicht', 'Jetzt mit Grund.')).status).toBe(303);
      expect(await begruendungen()).toEqual([{ wert: 'passt_nicht', text: 'Jetzt mit Grund.' }]);
    });

    it('speichert nichts, auch keine Begründung, wenn sich der Stand inzwischen geändert hat', async () => {
      const alt = await begruendungsFormular();
      await entscheiden('interessant', undefined, alt);
      expect(await entscheiden('passt_nicht', 'Zu spät.', alt)).toMatchObject({ status: 303, ort: `${detail()}?hinweis=entscheidung-geaendert` });
      expect(await anzahlEntscheidungen()).toBe(1);
      expect(await begruendungen()).toEqual([]);
    });

    it('weist eine Bestätigung für einen anderen Wert ab', async () => {
      const felder = await begruendungsFormular();
      const antwort = await entscheiden('passt_nicht', 'Grund', { ...felder, token_passt_nicht: felder.token_interessant ?? '' });
      expect(antwort).toMatchObject({ status: 303, ort: `${detail()}?hinweis=abgelaufen` });
      expect(await anzahlEntscheidungen()).toBe(0);
    });
  });

  describe('der Verlauf', () => {
    it('zeigt alle Entscheidungen, neueste zuerst, die zurückgenommene mit Begründung und Rückzug', async () => {
      await entscheiden('passt_nicht', 'Zu weit weg.');
      const zurueck = await zuruecknehmenFelder();
      await app.inject({ method: 'POST', url: `${detail()}/entscheidung-zuruecknehmen`, headers: { ...FORMULAR_KOPF, ...HERKUNFT }, payload: formular(zurueck) });
      await entscheiden('interessant', 'Doch interessant.');

      const { html } = await seite();

      const verlauf = html.slice(html.indexOf('Verlauf der Entscheidungen'));
      expect(verlauf.indexOf('Vorgemerkt')).toBeGreaterThan(-1);
      expect(verlauf.indexOf('Vorgemerkt')).toBeLessThan(verlauf.indexOf('Passt nicht'));
      expect(verlauf).toContain('Doch interessant.');
      expect(verlauf).toContain('Zu weit weg.');
      expect(verlauf).toMatch(/Zurückgenommen von Ben Beispiel,/);
      expect(verlauf.match(/Zurückgenommen von/g)).toHaveLength(1);
    });

    it('zeigt ohne Entscheidung keinen Verlauf', async () => {
      expect((await seite()).html).not.toContain('Verlauf der Entscheidungen');
    });

    it('maskiert die Begründung', async () => {
      await entscheiden('passt_nicht', '<script>alert(1)</script> & "Zitat"');
      const { html } = await seite();
      expect(html).not.toContain('<script>alert(1)');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Zitat&quot;');
    });

    it('fällt bei einer Option, die der Block nicht mehr kennt, auf den Wert zurück', async () => {
      await entscheiden('passt_nicht', 'Grund');

      const verlauf = await entscheidungsVerlauf(pool, { modul: 'auswahl', vorgangId: vorgang }, []);

      expect(verlauf).toEqual([expect.objectContaining({ wert: 'passt_nicht', kurz: 'passt_nicht', von: 'Ben Beispiel', begruendung: 'Grund' })]);
      expect(verlauf[0]?.zurueckgenommenVon).toBeUndefined();
    });
  });

  describe('registerModulEntscheidungRoutes ohne detailNeuSenden (Paket-API wie 2.0)', () => {
    it('führt eine abgelehnte Begründung per 303 mit Hinweis auf die Detailseite, nichts gespeichert', async () => {
      const nackt = Fastify();
      const modul = (await aktiveModule(pool)).find((eintrag) => eintrag.kennung === 'auswahl');
      if (modul === undefined) {
        throw new Error('Modul auswahl fehlt');
      }
      const zugang: Zugang = { angemeldet: true, rolle: BEN.rolle, zweiterFaktorAktiv: true, benutzerId: BEN.id };
      const pruefen: VorgangAktionPruefen = (request) => Promise.resolve({ zugang, modul: modul as ModulMitAnsicht, db: pool, konto: BEN.id, id: request.params.id, detail: detailPfad('auswahl', request.params.id) });
      const routen = registerModulEntscheidungRoutes(nackt, () => new Date(), pruefen);
      await nackt.ready();
      const knopf = routen.ansicht(zugang, modul as ModulMitAnsicht, vorgang, undefined, undefined, undefined)?.begruendung?.optionen.find((option) => option.wert === 'passt_nicht');

      const antwort = await nackt.inject({
        method: 'POST',
        url: `${detail()}/entscheiden`,
        payload: { wert: 'passt_nicht', erwartet: 'offen', bis_passt_nicht: knopf?.bis, token_passt_nicht: knopf?.token, begruendung: '  ' },
      });
      await nackt.close();

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(`${detail()}?hinweis=begruendung-fehlt`);
      expect(await anzahlEntscheidungen()).toBe(0);
      expect(routen.ansicht(zugang, modul as ModulMitAnsicht, vorgang, undefined, undefined, 'begruendung-fehlt')?.meldung).toContain('Bitte begründen Sie die Entscheidung');
    });
  });

  describe('die Abfrage des Agenten', () => {
    it('liefert die Begründung mit, ohne Begründung null', async () => {
      await entscheiden('passt_nicht', 'Zu weit weg.');
      const antwort = await app.inject({ method: 'GET', url: '/intern/vorgaenge/entscheidungen?modul=auswahl', headers: { authorization: `Bearer ${lesen}` } });
      expect(antwort.json()).toEqual({ entscheidungen: [{ id: vorgang, wert: 'passt_nicht', von: 'Ben Beispiel', am: expect.any(String) as unknown, begruendung: 'Zu weit weg.' }] });

      const zurueck = await zuruecknehmenFelder();
      await app.inject({ method: 'POST', url: `${detail()}/entscheidung-zuruecknehmen`, headers: { ...FORMULAR_KOPF, ...HERKUNFT }, payload: formular(zurueck) });
      await entscheiden('interessant', '');
      const danach = await app.inject({ method: 'GET', url: '/intern/vorgaenge/entscheidungen?modul=auswahl', headers: { authorization: `Bearer ${lesen}` } });
      expect(danach.json<{ entscheidungen: { begruendung: unknown }[] }>().entscheidungen[0]?.begruendung).toBeNull();
    });
  });
});
