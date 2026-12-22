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

    it('zeigt „–" bei Nenner 0, die Vorperiode (gestern) bleibt als Zusatz', async () => {
      const { text } = await seite('/module/kundengewinnung?zeitraum=heute');

      // Heute: 100 € bei 1 Lead mit Kennung und 0 Aufträgen; gestern: 100 € bei 9 Leads und 1 Auftrag.
      expect(text).toContain('Kosten pro Lead 100,00 € Gestern: 11,11 €');
      expect(text).toContain('Kosten pro Auftrag – Gestern: 100,00 €');
    });
  });
});
