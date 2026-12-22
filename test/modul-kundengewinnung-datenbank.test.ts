/**
 * Das Modul „Kundengewinnung" (COPI-265) gegen eine echte PostgreSQL: Beispiel-View und Block aus `docs/beispiele`
 * (Ansichtstyp `kennzahlen` mit Quoten und verborgenen Spalten), die Modulseite mit und ohne Filter gegen eine Handrechnung.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Legt die Beispiel-View an und entfernt sie am Ende. Niemals gegen eine
 * Kundendatenbank laufen lassen.
 */
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import type { SitzungLesen } from '../src/auth/zwei-faktor-tor.js';
import { modulEinspielen } from '../src/module/modul-speicher.js';
import { buildApp } from '../src/server/app.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;

// Die View zählt vom heutigen Tag zurück: auf die feste Test-Uhr (JETZT) festnageln.
const VIEW_SQL = readFileSync('docs/beispiele/v_modul_kundengewinnung.sql', 'utf8').replaceAll('CURRENT_DATE', "'2026-09-30'::date");
const BLOCK_YAML = readFileSync('docs/beispiele/kundengewinnung.cockpit.yaml', 'utf8');

/** Mittwoch, 30.09.2026, 14:00 in Berlin. */
const JETZT = new Date('2026-09-30T12:00:00Z');

const MIT_FAKTOR: SitzungLesen = () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true });

const ZUGANG: Zugang = { angemeldet: true, rolle: 'betreuer' satisfies Rolle, zweiterFaktorAktiv: true, benutzerId: 'test' };

const DROP_VIEW = 'DROP VIEW IF EXISTS cockpit.v_modul_kundengewinnung';

/** Der Text einer Kachel: die Beschriftung, der Wert und der Zusatz stehen im HTML dicht beieinander. */
function sichtbar(html: string): string {
  return html.replaceAll(/<[^>]*>/g, ' ').replaceAll(' ', ' ').replaceAll(/\s+/g, ' ');
}

describe.skipIf(!datenbankUrl)('Modul „Kundengewinnung": Quoten und verborgene Spalten (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;

  async function seite(url: string) {
    const antwort = await app.inject({ method: 'GET', url });
    return { text: sichtbar(antwort.body), html: antwort.body, status: antwort.statusCode };
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    await pool.query(DROP_VIEW);
    await pool.query(VIEW_SQL);
    app = buildApp({ nodeEnv: 'test' }, { pool, jetzt: () => JETZT, sitzungLesen: MIT_FAKTOR, zugangLesen: () => Promise.resolve(ZUGANG) });
    await app.ready();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM cockpit.modul');
  });

  afterAll(async () => {
    await app.close();
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query(DROP_VIEW);
    await pool.end();
  });

  it('nimmt den Beispiel-Block an und lehnt eine verborgene Spalte ab, die in der View keine Zahl ist', async () => {
    expect(await modulEinspielen(pool, { rohtext: BLOCK_YAML, akteur: 'konsole' })).toMatchObject({ ok: true, kennung: 'kundengewinnung' });

    // „kanal" ist in der View Text; als verborgene Spalte ersetzt sie leads_kennung ganz, die Aufteilung „Je Kanal" entfällt.
    const rohtext = BLOCK_YAML.replaceAll('leads_kennung', 'kanal').replace(/^.*label: "Je Kanal".*\n/m, '');
    const ergebnis = await modulEinspielen(pool, { rohtext, akteur: 'konsole' });

    expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringContaining('kanal') as string });
  });

  describe('Modulseite', () => {
    beforeEach(async () => {
      await modulEinspielen(pool, { rohtext: BLOCK_YAML, akteur: 'konsole' });
    });

    // Handrechnung, 7 Tage (24.09. bis 30.09.) gegen die 7 Tage davor (17.09. bis 23.09.):
    // jetzt: Ausgaben 260 €, Leads 17, Termine 4, Angebote 3, Aufträge 2, Umsatz 1.500 €, mit Kennung 13 Leads und 2 Aufträge;
    // davor: Ausgaben 120 €, Umsatz 800 €, mit Kennung 10 Leads und 1 Auftrag.
    it('zeigt sechs Spalten-Kacheln, „Je Tag" und drei Quoten aus den Summen, mit der Vorperiode', async () => {
      const { text, status, html } = await seite('/module/kundengewinnung?zeitraum=7');

      expect(status).toBe(200);
      for (const label of ['Werbeausgaben', 'Leads', 'Termine', 'Angebote', 'Aufträge', 'Umsatz netto', 'Je Tag', 'Kosten pro Lead', 'Kosten pro Auftrag', 'ROAS']) {
        expect(text).toContain(label);
      }
      expect(text).not.toContain('Leads mit Kennung');
      expect(text).not.toContain('Aufträge mit Kennung');
      expect(html.indexOf('Je Tag')).toBeLessThan(html.indexOf('Kosten pro Lead'));
      expect(html.indexOf('Kosten pro Lead')).toBeLessThan(html.indexOf('Kosten pro Auftrag'));
      expect(html.indexOf('Kosten pro Auftrag')).toBeLessThan(html.indexOf('ROAS'));
      // 260 € / 13 Leads = 20 € (das Mittel der Tagesquoten wäre 55 €); davor 120 € / 10 = 12 €.
      expect(text).toContain('Kosten pro Lead 20,00 € Zeitraum davor: 12,00 €');
      // 260 € / 2 Aufträge = 130 €; davor 120 € / 1 = 120 €.
      expect(text).toContain('Kosten pro Auftrag 130,00 € Zeitraum davor: 120,00 €');
      // 1.500 € / 260 € = 5,769; davor 800 / 120 = 6,667.
      expect(text).toContain('ROAS 5,8 Zeitraum davor: 6,7');
    });

    it('rechnet gefiltert auf einen Standort, auch die Vorperiode, mit demselben Filter', async () => {
      const { text } = await seite('/module/kundengewinnung?zeitraum=7&filter=Nord');

      // Nord jetzt: 200 €, 10 Leads mit Kennung, 1 Auftrag, 1.000 € Umsatz; davor: 80 €, 8 Leads, 1 Auftrag, 800 €.
      expect(text).toContain('Kosten pro Lead 20,00 € Zeitraum davor: 10,00 €');
      expect(text).toContain('Kosten pro Auftrag 200,00 € Zeitraum davor: 80,00 €');
      expect(text).toContain('ROAS 5 Zeitraum davor: 10');
    });

    // Trichter, 7 Tage: Leads 17, Termine 4, Angebote 3, Aufträge 2; Nord allein: 12, 3, 2, 1 (Süd: 5, 1, 1, 1).
    it('zeigt den Trichter nach den Kacheln und vor dem Diagramm, gerechnet über alle Standorte', async () => {
      const { text, html } = await seite('/module/kundengewinnung?zeitraum=7');

      expect(text).toContain('Trichter Leads 17 Termine 4 23,5 % von Leads Angebote 3 75 % von Termine Aufträge 2 66,7 % von Angebote');
      expect(html.indexOf('ROAS')).toBeLessThan(html.indexOf('kennzahlen-trichter'));
      expect(html.indexOf('kennzahlen-trichter')).toBeLessThan(html.indexOf('kennzahlen-verlauf'));
    });

    it('wirkt mit dem Filter über die Datenbank: andere Stufen und Quoten als ungefiltert', async () => {
      const nord = await seite('/module/kundengewinnung?zeitraum=7&filter=Nord');
      const sued = await seite('/module/kundengewinnung?zeitraum=7&filter=S%C3%BCd');

      expect(nord.text).toContain('Trichter Leads 12 Termine 3 25 % von Leads Angebote 2 66,7 % von Termine Aufträge 1 50 % von Angebote');
      expect(sued.text).toContain('Trichter Leads 5 Termine 1 20 % von Leads Angebote 1 100 % von Termine Aufträge 1 100 % von Angebote');
    });

    // Handrechnung der Vergleichstabelle, 7 Tage: Nord 200 € Ausgaben, 12 Leads, 3 Termine, 2 Angebote, 1 Auftrag, 1.000 € Umsatz,
    // 10 Leads und 1 Auftrag mit Kennung; Süd 60 €, 5, 1, 1, 1, 500 €, 3 und 1; Alle ist die Summe über den Zeitraum.
    it('zeigt die Vergleichstabelle je Standort mit Quoten je Zeile und „Alle" als letzter Zeile', async () => {
      const { text, html, status } = await seite('/module/kundengewinnung?zeitraum=7');

      expect(status).toBe(200);
      expect(html).toContain('<caption>');
      expect(html).toContain('<th scope="col">');
      expect(html).toContain('<th scope="row">');
      expect(html).toContain('<tfoot>');
      expect(html).toContain('href="/module/kundengewinnung?zeitraum=7&amp;filter=N');
      const nord = text.indexOf('Nord 200,00 € 12 3 2 1 1.000,00 € 20,00 € 200,00 € 5 ');
      const sued = text.indexOf('Süd 60,00 € 5 1 1 1 500,00 € 20,00 € 60,00 € 8,3 ');
      const alle = text.indexOf('Alle 260,00 € 17 4 3 2 1.500,00 € 20,00 € 130,00 € 5,8 ');
      expect(nord).toBeGreaterThan(-1);
      expect(sued).toBeGreaterThan(nord);
      expect(alle).toBeGreaterThan(sued);
      // Die Balkenliste des Standorts entfällt, die des Kanals bleibt.
      expect(html).not.toContain('href="/module/kundengewinnung?zeitraum=7&amp;filter=Nord" class="aufteilung-name"');
      expect(html).toContain('Je Kanal');
    });

    it('zeigt gefiltert keine Tabelle, und ohne darunter keine Fläche für den Standort', async () => {
      const { html, text } = await seite('/module/kundengewinnung?zeitraum=7&filter=Nord');

      expect(html).not.toContain('<table');
      expect(html).not.toContain('<tfoot');
      expect(text).not.toContain('Je Standort');
      expect(text).toContain('Je Kanal');
    });

    it('zeigt ohne tabelle die Balkenliste wie bisher', async () => {
      await modulEinspielen(pool, { rohtext: BLOCK_YAML.replace(', tabelle: true', ''), akteur: 'konsole' });
      const { html, text } = await seite('/module/kundengewinnung?zeitraum=7');

      expect(html).not.toContain('<table');
      expect(html).toContain('aufteilung-zeile');
      expect(text).toContain('Je Standort');
    });

    it('zeigt „–" bei Nenner 0, die Vorperiode (gestern) bleibt als Zusatz', async () => {
      const { text } = await seite('/module/kundengewinnung?zeitraum=heute');

      // Heute: 100 € bei 1 Lead mit Kennung und 0 Aufträgen; gestern: 100 € bei 9 Leads und 1 Auftrag.
      expect(text).toContain('Kosten pro Lead 100,00 € Gestern: 11,11 €');
      expect(text).toContain('Kosten pro Auftrag – Gestern: 100,00 €');
    });
  });

  describe('Vergleichstabelle mit eigenen Daten', () => {
    /** Ersetzt die Beispiel-View durch eine mit denselben Spalten und den Zeilen aus `auswahl`. */
    async function viewMit(auswahl: string): Promise<void> {
      await pool.query(DROP_VIEW);
      await pool.query(`CREATE VIEW cockpit.v_modul_kundengewinnung AS ${auswahl}`);
      await modulEinspielen(pool, { rohtext: BLOCK_YAML, akteur: 'konsole' });
    }

    const SPALTEN = `t.wert::numeric AS wert, t.leads::numeric AS leads, 0::numeric AS termine, 0::numeric AS angebote, t.auftraege::numeric AS auftraege,
      t.umsatz::numeric AS umsatz, t.leads_kennung::numeric AS leads_kennung, t.auftraege_kennung::numeric AS auftraege_kennung, t.bereich::text AS bereich, 'Suche'::text AS kanal`;

    // Handrechnung, heute: Nord = (100 € + 50 €) bei 4 + 1 = 5 Leads mit Kennung und 0 Aufträgen mit Kennung, 300 € Umsatz;
    // ohne Wert: 40 € bei 2 Leads und 1 Auftrag mit Kennung, 80 € Umsatz; Alle: 190 € bei 7 Leads, 1 Auftrag, 380 €.
    it('rechnet je Zeile aus Summen: Nenner 0 ergibt „–", ohne Wert heißt „nicht zugeordnet"', async () => {
      await viewMit(`SELECT '2026-09-30'::date AS tag, ${SPALTEN} FROM (VALUES
        (100, 5, 0, 300, 4, 0, 'Nord'), (50, 0, 0, 0, 1, 0, 'Nord'), (40, 2, 1, 80, 2, 1, NULL)
      ) AS t (wert, leads, auftraege, umsatz, leads_kennung, auftraege_kennung, bereich)`);
      const { text } = await seite('/module/kundengewinnung?zeitraum=heute');

      expect(text).toContain('Nord 150,00 € 5 0 0 0 300,00 € 30,00 € – 2 ');
      expect(text).toContain('nicht zugeordnet 40,00 € 2 0 0 1 80,00 € 20,00 € 40,00 € 2 ');
      expect(text).toContain('Alle 190,00 € 7 0 0 1 380,00 € 27,14 € 190,00 € 2 ');
    });

    // 25 Standorte mit 99 € bis 75 € und ein Wert ohne Standort mit 10 €: zusammen 26 Werte und 2.185 €.
    it('zeigt höchstens 20 Zeilen, „+ n weitere" und „Alle" über alle Werte', async () => {
      await viewMit(`SELECT '2026-09-30'::date AS tag, (100 - g)::numeric AS wert, 1::numeric AS leads, 0::numeric AS termine, 0::numeric AS angebote,
        0::numeric AS auftraege, 0::numeric AS umsatz, 1::numeric AS leads_kennung, 0::numeric AS auftraege_kennung,
        ('S' || lpad(g::text, 2, '0'))::text AS bereich, 'Suche'::text AS kanal FROM generate_series(1, 25) AS g
        UNION ALL SELECT '2026-09-30'::date, 10, 0, 0, 0, 0, 0, 0, 0, NULL::text, 'Suche'::text`);
      const { html, text } = await seite('/module/kundengewinnung?zeitraum=heute');

      expect(html.match(/<th scope="row"><a /g)).toHaveLength(20);
      expect(text).toContain('S01 99,00 €');
      expect(text).toContain('S20 80,00 €');
      expect(text).not.toContain('S21');
      expect(text).toContain('+ 6 weitere');
      expect(text).toContain('Alle 2.185,00 € 25 ');
    });
  });
});
