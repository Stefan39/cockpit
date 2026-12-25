/**
 * Aufträge zwischen Modulen (COPI-260, Migration 0081) gegen eine echte PostgreSQL: die Tabelle `cockpit.auftrag` (feste Inhalte,
 * Übergänge nur vorwärts, nie löschen), der Knopf auf der Detailseite, Beauftragen und Zurückziehen samt Rechten und Bestätigung
 * und die Wettläufe zweier Menschen und eines Menschen mit dem Agenten (Review Focus 2).
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { BESTAETIGUNG_GUELTIG_MS } from '../src/auth/bestaetigung.js';
import type { SitzungLesen } from '../src/auth/zwei-faktor-tor.js';
import { auftragAnnehmen, auftragErledigen, auftragZurueckziehen } from '../src/module/auftrag.js';
import { modulBlockPruefen } from '../src/module/block.js';
import { modulViewPruefen } from '../src/module/registry.js';
import { buildApp } from '../src/server/app.js';
import { AUFTRAG_RECHT, deaktivieren, einspielen, quelleAbbauen, quelleAnlegen, TICKET_AUFTRAG, wartetAufSperre, wissenManifest, zielManifest } from './auftrag-hilfen.js';
import { betreuerDarf, betreuerZugriffeAbraeumen, formular, FORMULAR_KOPF, kontenLoeschen, protokollMarke, protokollSeit, wieImBetrieb, modulVermieten } from './hilfen.js';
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

const ANNA: Person = { id: 'konto-anna', name: 'Anna <Albers>', rolle: 'betrieb_mitarbeiter' };
const BEA: Person = { id: 'konto-bea', name: 'Bea Berger', rolle: 'betriebs_admin' };
const BEN: Person = { id: 'konto-ben', name: 'Ben Betreuer', rolle: 'betreuer' };

const DETAIL = '/module/wissen/idee-1';
const BEAUFTRAGEN = `${DETAIL}/beauftragen`;
const ZURUECKZIEHEN = `${DETAIL}/auftrag-zurueckziehen`;
const AGENT = 'api_token_1';
const TICKET = { schluessel: 'ABC-1', url: 'https://tickets.example.org/browse/ABC-1' };

describe.skipIf(!datenbankUrl)('Aufträge zwischen Modulen (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let aktuell: Zugang;
  let versatz = 0;

  const als = (person: Person, zusatz: Partial<Zugang> = {}): void => {
    aktuell = { angemeldet: true, zweiterFaktorAktiv: true, benutzerId: person.id, rolle: person.rolle, ...zusatz };
  };

  async function seite(url = DETAIL): Promise<string> {
    return (await app.inject({ method: 'GET', url, headers: { host: HOST } })).body;
  }

  /** Die versteckten Felder des Formulars an `ziel`; `undefined`, wenn die Seite es nicht zeigt. */
  function felder(html: string, ziel: string): Record<string, string> | undefined {
    const treffer = html.match(new RegExp(`<form method="post" action="${ziel}"[^>]*>([\\s\\S]*?)</form>`));
    return treffer === null ? undefined : Object.fromEntries([...(treffer[1] ?? '').matchAll(/<input type="hidden" name="([a-z_]+)" value="([^"]*)">/g)].map((feld) => [feld[1] ?? '', feld[2] ?? '']));
  }

  async function formularVon(ziel: string): Promise<Record<string, string>> {
    const gefunden = felder(await seite(), ziel);
    if (gefunden === undefined) {
      throw new Error(`Kein Formular an ${ziel}`);
    }
    return gefunden;
  }

  async function senden(ziel: string, werte: Record<string, string>, kopf: Record<string, string> = HERKUNFT) {
    const antwort = await app.inject({ method: 'POST', url: ziel, headers: { ...FORMULAR_KOPF, ...kopf }, payload: formular(werte) });
    return { status: antwort.statusCode, ort: antwort.headers.location };
  }

  const beauftragen = async () => senden(BEAUFTRAGEN, await formularVon(BEAUFTRAGEN));

  async function zeilen(): Promise<Record<string, unknown>[]> {
    return (
      await pool.query<Record<string, unknown>>(
        `SELECT id::text AS id, von_modul, vorgang_id, kennung, an_modul, faehigkeit, inhalt, domains, beauftragt_von,
                angenommen_am IS NOT NULL AS angenommen, erledigt_am IS NOT NULL AS erledigt, geloescht_von
           FROM cockpit.auftrag ORDER BY id`,
      )
    ).rows;
  }

  /** Ein offener Auftrag an der Zeile `idee-1`, an der Seite vorbei. */
  async function anlegen(vorgang = 'idee-1'): Promise<string> {
    const ergebnis = await pool.query<{ id: string }>(
      `INSERT INTO cockpit.auftrag (von_modul, vorgang_id, kennung, an_modul, faehigkeit, inhalt, domains, beauftragt_von)
       VALUES ('wissen', $1, 'ticket', 'tickets', 'anlegen', '{"titel": "Idee", "beschreibung": null}', '{tickets.example.org}', $2) RETURNING id::text AS id`,
      [vorgang, ANNA.id],
    );
    return ergebnis.rows[0]?.id ?? '';
  }

  const annehmen = (id: string) => auftragAnnehmen(pool, { modul: 'tickets', id, akteur: AGENT });
  const erledigen = (id: string) => auftragErledigen(pool, { modul: 'tickets', id, akteur: AGENT, ...TICKET });

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    await quelleAnlegen(pool);
    app = buildApp({ nodeEnv: 'test' }, { pool, jetzt: () => new Date(Date.now() + versatz), sitzungLesen: MIT_FAKTOR, zugangLesen: () => Promise.resolve(aktuell) });
    await app.ready();
  });

  beforeEach(async () => {
    versatz = 0;
    await kontenLoeschen(pool);
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DELETE FROM cockpit.auftrag_test_quelle');
    await pool.query(
      `INSERT INTO cockpit.auftrag_test_quelle (id, titel, stand, text) VALUES
         ('idee-1', 'Suche <b>verbessern</b>', 'geplant', E'Erste Zeile\nZweite'), ('idee-2', 'Noch offen', 'offen', NULL), ('idee-3', ' ', 'geplant', NULL)`,
    );
    for (const person of [ANNA, BEA, BEN]) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, $2, $3, true, $4)`, [person.id, person.name, `${person.id}@example.org`, person.rolle]);
    }
    await einspielen(pool, wissenManifest());
    await einspielen(pool, zielManifest());
    als(ANNA);
  });

  afterAll(async () => {
    await app.close();
    await kontenLoeschen(pool);
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await quelleAbbauen(pool);
    await pool.end();
  });

  describe('die Tabelle (Migration 0081)', () => {
    const aendern = (id: string, satz: string) => pool.query(`UPDATE cockpit.auftrag SET ${satz} WHERE id = $1`, [id]);
    const ERLEDIGT = `erledigt_am = now(), ergebnis_schluessel = 'A-1', ergebnis_url = 'https://tickets.example.org/A-1'`;
    const ZURUECK = `geloescht_am = now(), geloescht_von = '${BEA.id}'`;

    it.each([
      `inhalt = '{"titel": "Anders", "beschreibung": null}'`,
      `domains = '{fremd.example.org}'`,
      `an_modul = 'andere'`,
      `faehigkeit = 'loeschen'`,
      `von_modul = 'andere'`,
      `vorgang_id = 'idee-2'`,
      `kennung = 'anderer'`,
      `beauftragt_von = '${BEA.id}'`,
      `beauftragt_am = now() - interval '1 day'`,
    ])('lässt sich nach der Anlage nicht ändern: %s', async (satz) => {
      await expect(aendern(await anlegen(), satz)).rejects.toThrow(/auftrag_unveraenderlich/);
    });

    it('geht nur vorwärts: angenommen, dann erledigt, danach nichts mehr', async () => {
      const id = await anlegen();

      await expect(aendern(id, ERLEDIGT)).rejects.toThrow(/auftrag_uebergang/);
      await expect(aendern(id, `angenommen_am = now(), ${ERLEDIGT}`)).rejects.toThrow(/auftrag_uebergang/);
      await aendern(id, 'angenommen_am = now()');
      await expect(aendern(id, 'angenommen_am = NULL')).rejects.toThrow(/auftrag_uebergang/);
      await expect(aendern(id, ZURUECK)).rejects.toThrow(/auftrag_uebergang/);
      await aendern(id, ERLEDIGT);
      await expect(aendern(id, `ergebnis_schluessel = 'A-2'`)).rejects.toThrow(/auftrag_uebergang/);
      await expect(aendern(id, `erledigt_am = NULL, ergebnis_schluessel = NULL, ergebnis_url = NULL`)).rejects.toThrow(/auftrag_uebergang/);
      await expect(aendern(id, ZURUECK)).rejects.toThrow(/auftrag_uebergang/);
    });

    it('ein zurückgezogener Auftrag bleibt es', async () => {
      const id = await anlegen();
      await aendern(id, ZURUECK);

      await expect(aendern(id, 'angenommen_am = now()')).rejects.toThrow(/auftrag_uebergang/);
      await expect(aendern(id, 'geloescht_am = NULL, geloescht_von = NULL')).rejects.toThrow(/auftrag_uebergang/);
    });

    it('beginnt offen, ist vollständig und wird nie gelöscht', async () => {
      const einfuegen = (spalten: string, werte: string, inhalt = '{"titel": "Idee", "beschreibung": null}') =>
        pool.query(
          `INSERT INTO cockpit.auftrag (von_modul, vorgang_id, kennung, an_modul, faehigkeit, inhalt, domains, beauftragt_von${spalten})
           VALUES ('wissen', 'x', 'ticket', 'tickets', 'anlegen', $1::jsonb, '{tickets.example.org}', $2${werte})`,
          [inhalt, ANNA.id],
        );

      await expect(einfuegen(', angenommen_am', ', now()')).rejects.toThrow(/auftrag_uebergang/);
      await expect(einfuegen('', '', '{}')).rejects.toMatchObject({ constraint: 'auftrag_inhalt_form' });
      await expect(einfuegen('', '', '{"titel": "Idee", "beschreibung": 7}')).rejects.toMatchObject({ constraint: 'auftrag_inhalt_form' });
      const id = await anlegen();
      await expect(aendern(id, 'geloescht_am = now()')).rejects.toMatchObject({ constraint: 'auftrag_zurueckgezogen_vollstaendig' });
      await aendern(id, 'angenommen_am = now()');
      await expect(aendern(id, `erledigt_am = now(), ergebnis_schluessel = 'A-1'`)).rejects.toMatchObject({ constraint: 'auftrag_ergebnis_vollstaendig' });
      await expect(aendern(id, `erledigt_am = now(), ergebnis_schluessel = 'A-1', ergebnis_url = 'javascript:alert(1)'`)).rejects.toMatchObject({ constraint: 'auftrag_ergebnis_https' });
      await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.auftrag')).rejects.toThrow(/nie_loeschen/);
    });

    it('kennt je Zeile und Kennung nur einen lebenden Auftrag, auch nach der Erledigung', async () => {
      const id = await anlegen();
      await annehmen(id);
      await erledigen(id);

      await expect(anlegen()).rejects.toMatchObject({ constraint: 'auftrag_ein_lebender' });
    });
  });

  describe('Typen der Auftragsspalten', () => {
    const block = (spalte: string, auftrag: Record<string, unknown> = {}) => {
      const geprueft = modulBlockPruefen({
        ...(wissenManifest().ansicht as Record<string, unknown>),
        view: 'v_modul_test_auftrag_typ',
        spalten: [...new Set([spalte, 'nummer'])].map((name) => ({ name, label: name })),
        auftraege: [{ ...TICKET_AUFTRAG, titel: spalte, beschreibung: spalte, wenn: { spalte, werte: ['1'] }, ...auftrag }],
      });
      if (!geprueft.ok) {
        throw new Error(geprueft.grund);
      }
      return geprueft.block;
    };

    beforeAll(() =>
      pool.query(`CREATE OR REPLACE VIEW cockpit.v_modul_test_auftrag_typ AS
        SELECT id, titel, status, aktualisiert_am, stand::varchar(20) AS kurz, 1 AS nummer, stand FROM cockpit.auftrag_test_quelle`),
    );
    afterAll(() => pool.query('DROP VIEW cockpit.v_modul_test_auftrag_typ'));

    it.each(['stand', 'kurz'])('nimmt eine Spalte vom Typ text oder character varying an (%s)', async (spalte) => {
      expect(await modulViewPruefen(pool, block(spalte))).toEqual({ ok: true });
    });

    it.each([
      ['titel', { titel: 'nummer' }],
      ['beschreibung', { beschreibung: 'nummer' }],
      ['wenn.spalte', { wenn: { spalte: 'nummer', werte: ['1'] } }],
    ])('lehnt %s mit anderem Typ ab', async (_name, auftrag) => {
      expect(await modulViewPruefen(pool, block('stand', auftrag))).toEqual({
        ok: false,
        grund: 'Die Spalte nummer in cockpit.v_modul_test_auftrag_typ hat den Typ integer, erwartet text oder character varying.',
      });
    });

    it('lässt Blöcke ohne auftraege unberührt', async () => {
      expect(await modulViewPruefen(pool, { ...block('nummer'), auftraege: undefined, eingriffe: [] })).toEqual({ ok: true });
    });
  });

  describe('Beauftragen', () => {
    it('zeigt den Knopf an der geplanten Zeile und hält den Auftrag mit dem Stand beim Klick fest', async () => {
      const marke = await protokollMarke(pool);
      const werte = await formularVon(BEAUFTRAGEN);
      expect(Object.keys(werte).sort()).toEqual(['auftrag', 'bis', 'token']);

      expect(await senden(BEAUFTRAGEN, werte)).toEqual({ status: 303, ort: DETAIL });
      await pool.query(`UPDATE cockpit.auftrag_test_quelle SET titel = 'Später geändert', text = 'anders' WHERE id = 'idee-1'`);

      const gespeichert = await zeilen();
      expect(gespeichert).toEqual([
        {
          id: expect.any(String) as string,
          von_modul: 'wissen',
          vorgang_id: 'idee-1',
          kennung: 'ticket',
          an_modul: 'tickets',
          faehigkeit: 'anlegen',
          inhalt: { titel: 'Suche <b>verbessern</b>', beschreibung: 'Erste Zeile\nZweite' },
          domains: ['tickets.example.org'],
          beauftragt_von: ANNA.id,
          angenommen: false,
          erledigt: false,
          geloescht_von: null,
        },
      ]);
      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'auftrag_angelegt', akteur: ANNA.id, ziel: null, einzelheiten: { auftrag_id: Number(gespeichert[0]?.id) } }]);
    });

    it('liest den Inhalt beim Absenden frisch aus der View, nicht aus dem Formular', async () => {
      const werte = await formularVon(BEAUFTRAGEN);
      await pool.query(`UPDATE cockpit.auftrag_test_quelle SET titel = 'Neuer Titel', text = NULL WHERE id = 'idee-1'`);

      await senden(BEAUFTRAGEN, { ...werte, titel: 'Gefälscht', beschreibung: 'Gefälscht' });

      expect((await zeilen())[0]?.inhalt).toEqual({ titel: 'Neuer Titel', beschreibung: null });
    });

    it('zeigt danach den Stand mit Namen, maskiert, und keinen Knopf mehr', async () => {
      await beauftragen();

      const html = await seite();

      expect(html).toContain('Beauftragt von Anna &lt;Albers&gt;');
      expect(html).not.toContain('Anna <Albers>');
      expect(felder(html, BEAUFTRAGEN)).toBeUndefined();
      expect(felder(html, ZURUECKZIEHEN)).toBeDefined();
    });

    it.each([
      ['fehlt', () => pool.query(`DELETE FROM cockpit.modul WHERE kennung = 'tickets'`)],
      ['inaktiv ist', () => deaktivieren(pool, 'tickets')],
      ['die Fähigkeit nicht mehr bietet', () => einspielen(pool, zielManifest('schliessen'))],
    ])('wenn das Zielmodul %s: kein Knopf, und ein trotzdem gesendetes Formular speichert nichts', async (_name, aendern) => {
      const werte = await formularVon(BEAUFTRAGEN);
      const marke = await protokollMarke(pool);
      await aendern();

      expect(felder(await seite(), BEAUFTRAGEN)).toBeUndefined();
      expect(await senden(BEAUFTRAGEN, werte)).toEqual({ status: 303, ort: `${DETAIL}?hinweis=auftrag-nicht-moeglich` });
      expect(await zeilen()).toEqual([]);
      expect(await protokollSeit(pool, marke)).toEqual([]);
      expect(await seite(`${DETAIL}?hinweis=auftrag-nicht-moeglich`)).toContain('Es wurde nichts beauftragt');
    });

    it('steht die Zeile nicht mehr in wenn.werte, wird nichts gespeichert', async () => {
      const werte = await formularVon(BEAUFTRAGEN);
      await pool.query(`UPDATE cockpit.auftrag_test_quelle SET stand = 'verworfen' WHERE id = 'idee-1'`);

      expect(felder(await seite(), BEAUFTRAGEN)).toBeUndefined();
      expect(await senden(BEAUFTRAGEN, werte)).toEqual({ status: 303, ort: `${DETAIL}?hinweis=auftrag-nicht-moeglich` });
      expect(await zeilen()).toEqual([]);
    });

    it('ohne passenden Wert oder ohne Titel gibt es keinen Knopf', async () => {
      expect(await seite('/module/wissen/idee-2')).not.toContain('Ticket erzeugen');
      expect(await seite('/module/wissen/idee-3')).not.toContain('Ticket erzeugen');
    });

    it('eine verschwundene Zeile und eine unbekannte Auftragskennung enden in der neutralen 404', async () => {
      const werte = await formularVon(BEAUFTRAGEN);

      expect((await senden(BEAUFTRAGEN, { ...werte, auftrag: 'gibtsnicht' })).status).toBe(404);
      await pool.query(`DELETE FROM cockpit.auftrag_test_quelle WHERE id = 'idee-1'`);
      expect((await senden(BEAUFTRAGEN, werte)).status).toBe(404);
      expect(await zeilen()).toEqual([]);
    });

    it('eine kaputte View: 503, nichts gespeichert', async () => {
      const werte = await formularVon(BEAUFTRAGEN);
      await pool.query('ALTER VIEW cockpit.v_modul_test_auftrag RENAME COLUMN stand TO stand_alt');
      try {
        expect((await senden(BEAUFTRAGEN, werte)).status).toBe(503);
      } finally {
        await pool.query('ALTER VIEW cockpit.v_modul_test_auftrag RENAME COLUMN stand_alt TO stand');
      }
      expect(await zeilen()).toEqual([]);
    });

    it('ohne Herkunft 403; abgelaufen, gefälscht, für ein anderes Konto oder eine andere Zeile: zurück, nichts gespeichert', async () => {
      const werte = await formularVon(BEAUFTRAGEN);
      const abgelaufen = { status: 303, ort: `${DETAIL}?hinweis=abgelaufen` };

      expect((await senden(BEAUFTRAGEN, werte, { host: HOST })).status).toBe(403);
      expect(await senden(BEAUFTRAGEN, { ...werte, token: 'x' })).toEqual(abgelaufen);
      expect(await senden('/module/wissen/idee-2/beauftragen', werte)).toEqual({ status: 303, ort: '/module/wissen/idee-2?hinweis=abgelaufen' });
      als(BEA);
      expect(await senden(BEAUFTRAGEN, werte)).toEqual(abgelaufen);
      als(ANNA);
      versatz = BESTAETIGUNG_GUELTIG_MS + 60_000;
      expect(await senden(BEAUFTRAGEN, werte)).toEqual(abgelaufen);
      expect(await zeilen()).toEqual([]);
    });

    it('ein deaktiviertes Quellmodul nimmt nichts mehr an: 404', async () => {
      const werte = await formularVon(BEAUFTRAGEN);
      await deaktivieren(pool, 'wissen');

      expect((await senden(BEAUFTRAGEN, werte)).status).toBe(404);
      expect(await zeilen()).toEqual([]);
    });
  });

  describe('das beauftragende Modul ruht (COPI-261)', () => {
    it('nimmt auch ein altes Formular nicht an und zeigt keines mehr', async () => {
      const werte = await formularVon(BEAUFTRAGEN);
      await modulVermieten(pool, 'wissen', 20);

      expect((await senden(BEAUFTRAGEN, werte)).status).toBe(403);
      expect(await zeilen()).toEqual([]);
      expect(felder(await seite(), BEAUFTRAGEN)).toBeUndefined();
    });
  });

  describe('Domains aus einer Einstellung ohne Wert (COPI-261)', () => {
    const OHNE_DOMAINS = 'Nicht möglich, solange beim Modul unter „Einrichten“ keine erlaubten Domains eingetragen sind.';

    async function eintragen(wert: string | null): Promise<void> {
      await pool.query(`INSERT INTO cockpit.modul_einstellung (modul_kennung, einstellung, wert, gesetzt_von) VALUES ('wissen', 'ticketsystem', $1::jsonb, $2)`, [
        wert === null ? null : JSON.stringify(wert),
        BEA.id,
      ]);
    }

    beforeEach(async () => {
      const daten = { ...wissenManifest({ domains: undefined, domains_aus: 'ticketsystem' }), einstellungen: [{ kennung: 'ticketsystem', label: 'Ticketsystem', typ: 'text' }] };
      await einspielen(pool, JSON.parse(JSON.stringify(daten)) as Record<string, unknown>);
    });

    afterEach(async () => {
      await pool.query('DELETE FROM cockpit.modul_einstellung');
    });

    it('zeigt die Karte ohne Knopf und sagt, warum', async () => {
      const html = await seite();

      expect(html).toContain('id="auftrag-ticket"');
      expect(html).toContain(OHNE_DOMAINS);
      expect(felder(html, BEAUFTRAGEN)).toBeUndefined();
    });

    it('zeigt ohne das Recht des Auftrags weder Karte noch Grund', async () => {
      const daten = { ...wissenManifest({ domains: undefined, domains_aus: 'ticketsystem', recht: 'ideen_entscheiden' }), einstellungen: [{ kennung: 'ticketsystem', label: 'Ticketsystem', typ: 'text' }], rechte: [{ kennung: 'ideen_entscheiden', name: 'Ideen entscheiden', beschreibung: 'Darf über Ideen entscheiden' }] };
      await einspielen(pool, JSON.parse(JSON.stringify(daten)) as Record<string, unknown>);

      const html = await seite();

      expect(html).not.toContain('id="auftrag-ticket"');
      expect(html).not.toContain(OHNE_DOMAINS);
    });

    it('weist ein vorher geholtes Formular mit eigenem Hinweis ab und speichert nichts', async () => {
      await eintragen('tickets.example.org');
      const formular = await formularVon(BEAUFTRAGEN);
      await eintragen(null);

      const antwort = await senden(BEAUFTRAGEN, formular);

      expect(antwort).toEqual({ status: 303, ort: `${DETAIL}?hinweis=auftrag-ohne-domains` });
      expect(await seite(String(antwort.ort))).toContain(`<p>${OHNE_DOMAINS}`);
      expect(await zeilen()).toEqual([]);
    });

    it.each([
      ['die Zeile nicht zu wenn passt', '/module/wissen/idee-2'],
      ['der Titel fehlt', '/module/wissen/idee-3'],
    ])('zeigt keine Karte, wenn auch %s', async (_name, url) => {
      expect(await seite(url)).not.toContain('id="auftrag-ticket"');
    });

    it('zeigt keine Karte, wenn auch das Zielmodul fehlt', async () => {
      await deaktivieren(pool, 'tickets');

      expect(await seite()).not.toContain('id="auftrag-ticket"');
    });
  });

  describe('Rechte', () => {
    it('mit recht: ohne das Modulrecht kein Knopf und 403, mit ihm geht es', async () => {
      await einspielen(pool, wissenManifest({ recht: AUFTRAG_RECHT }));
      als(BEA);
      const werte = await formularVon(BEAUFTRAGEN);
      als(ANNA);

      expect(await seite()).not.toContain('Ticket erzeugen');
      expect((await senden(BEAUFTRAGEN, werte)).status).toBe(403);
      expect(await zeilen()).toEqual([]);
      als(BEA);
      expect((await senden(BEAUFTRAGEN, werte)).status).toBe(303);
      expect(await zeilen()).toHaveLength(1);
    });

    it('Zurückziehen verlangt dasselbe Recht; den Stand sieht auch, wer es nicht hat', async () => {
      await einspielen(pool, wissenManifest({ recht: AUFTRAG_RECHT }));
      await anlegen();
      als(BEA);
      const werte = await formularVon(ZURUECKZIEHEN);
      als(ANNA);

      const html = await seite();
      expect(html).toContain('Beauftragt von');
      expect(felder(html, ZURUECKZIEHEN)).toBeUndefined();
      expect((await senden(ZURUECKZIEHEN, werte)).status).toBe(403);
      expect((await zeilen())[0]?.geloescht_von).toBeNull();
    });

    it('ein Betreuer mit nur lesendem Zugriff sieht keinen Knopf und bekommt 403', async () => {
      const werte = await formularVon(BEAUFTRAGEN);
      await betreuerDarf(pool, 'wissen', 'lesen');
      als(BEN);

      expect(felder(await seite(), BEAUFTRAGEN)).toBeUndefined();
      expect((await senden(BEAUFTRAGEN, werte)).status).toBe(403);
      expect(await zeilen()).toEqual([]);
    });
  });

  describe('Zurückziehen', () => {
    it('markiert den Auftrag, protokolliert und erlaubt einen neuen', async () => {
      await beauftragen();
      const id = String((await zeilen())[0]?.id);
      const marke = await protokollMarke(pool);
      als(BEA);

      expect(await senden(ZURUECKZIEHEN, await formularVon(ZURUECKZIEHEN))).toEqual({ status: 303, ort: DETAIL });

      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'auftrag_zurueckgezogen', akteur: BEA.id, ziel: null, einzelheiten: { auftrag_id: Number(id) } }]);
      expect((await beauftragen()).status).toBe(303);
      expect((await zeilen()).map((zeile) => zeile.geloescht_von)).toEqual([BEA.id, null]);
    });

    it('trifft nie einen neueren Auftrag: ein altes Formular ändert nichts', async () => {
      await beauftragen();
      const alt = await formularVon(ZURUECKZIEHEN);
      await senden(ZURUECKZIEHEN, alt);
      await beauftragen();

      expect((await senden(ZURUECKZIEHEN, alt)).ort).toBe(`${DETAIL}?hinweis=auftrag-geaendert`);
      expect((await zeilen())[1]?.geloescht_von).toBeNull();
    });

    it('geht auch ohne Zielmodul und wenn die Zeile nicht mehr zu wenn passt', async () => {
      await beauftragen();
      const werte = await formularVon(ZURUECKZIEHEN);
      await deaktivieren(pool, 'tickets');
      await pool.query(`UPDATE cockpit.auftrag_test_quelle SET stand = 'verworfen' WHERE id = 'idee-1'`);

      expect(await senden(ZURUECKZIEHEN, werte)).toEqual({ status: 303, ort: DETAIL });
      expect((await zeilen())[0]?.geloescht_von).toBe(ANNA.id);
    });
  });

  describe('der Stand auf der Detailseite', () => {
    it('angenommen: „In Arbeit“, ohne Zurückziehen', async () => {
      await beauftragen();
      await annehmen(String((await zeilen())[0]?.id));

      const html = await seite();

      expect(html).toContain('In Arbeit');
      expect(felder(html, ZURUECKZIEHEN)).toBeUndefined();
      expect(felder(html, BEAUFTRAGEN)).toBeUndefined();
    });

    it('erledigt: der Schlüssel als Link in neuem Tab, auch ohne Zielmodul, und kein zweiter Auftrag', async () => {
      const werte = await formularVon(BEAUFTRAGEN);
      await beauftragen();
      const id = String((await zeilen())[0]?.id);
      await annehmen(id);
      expect(await seite()).toContain(TICKET_AUFTRAG.hinweis);
      await erledigen(id);
      expect(await seite()).not.toContain(TICKET_AUFTRAG.hinweis);

      expect((await senden(BEAUFTRAGEN, werte)).ort).toBe(`${DETAIL}?hinweis=auftrag-besteht`);
      expect(await zeilen()).toHaveLength(1);
      await deaktivieren(pool, 'tickets');
      const html = await seite();
      expect(html).toMatch(/<a class="extern-link" href="https:\/\/tickets\.example\.org\/browse\/ABC-1" rel="noopener noreferrer" target="_blank">ABC-1</);
      expect(felder(html, BEAUFTRAGEN)).toBeUndefined();
      expect(html).not.toMatch(/ style=/);
    });

    it('zeigt ein Ergebnis maskiert', async () => {
      const id = await anlegen();
      await annehmen(id);
      await auftragErledigen(pool, { modul: 'tickets', id, akteur: AGENT, schluessel: '<img src=x>', url: TICKET.url });

      const html = await seite();

      expect(html).toContain('&lt;img src=x&gt;');
      expect(html).not.toContain('<img src=x>');
    });
  });

  describe('gleichzeitig (Review Focus 2)', () => {
    /** Hält in einer eigenen Verbindung `sql` ungespeichert, startet `andere`, wartet, bis sie an der Sperre hängt, und speichert dann. */
    async function waehrend<T>(sql: string, werte: readonly unknown[], andere: () => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql, [...werte]);
        const lauf = andere();
        await wartetAufSperre(pool);
        await client.query('COMMIT');
        return await lauf;
      } finally {
        client.release(true);
      }
    }

    it('zwei Klicks zugleich: genau ein Auftrag und ein Protokolleintrag, der andere bekommt den Hinweis', async () => {
      const anna = await formularVon(BEAUFTRAGEN);
      const marke = await protokollMarke(pool);

      const orte = (await Promise.all(Array.from({ length: 5 }, () => senden(BEAUFTRAGEN, anna)))).map((antwort) => antwort.ort);

      expect(orte.filter((ort) => ort === DETAIL)).toHaveLength(1);
      expect(orte.filter((ort) => ort === `${DETAIL}?hinweis=auftrag-besteht`)).toHaveLength(4);
      expect(await zeilen()).toHaveLength(1);
      expect(await protokollSeit(pool, marke)).toHaveLength(1);
      expect(await seite(`${DETAIL}?hinweis=auftrag-besteht`)).toContain('Diesen Auftrag gibt es schon');
    });

    it('ein Klick wartet auf den noch offenen Auftrag einer anderen Verbindung und verliert dann', async () => {
      const werte = await formularVon(BEAUFTRAGEN);

      const antwort = await waehrend(
        `INSERT INTO cockpit.auftrag (von_modul, vorgang_id, kennung, an_modul, faehigkeit, inhalt, domains, beauftragt_von)
         VALUES ('wissen', 'idee-1', 'ticket', 'tickets', 'anlegen', '{"titel": "Von Bea", "beschreibung": null}', '{tickets.example.org}', $1)`,
        [BEA.id],
        () => senden(BEAUFTRAGEN, werte),
      );

      expect(antwort).toEqual({ status: 303, ort: `${DETAIL}?hinweis=auftrag-besteht` });
      expect((await zeilen()).map((zeile) => zeile.beauftragt_von)).toEqual([BEA.id]);
    });

    it('der Agent nimmt an, während jemand zurückzieht: angenommen gewinnt, die Seite sagt es', async () => {
      const id = await anlegen();
      const werte = await formularVon(ZURUECKZIEHEN);

      const antwort = await waehrend('UPDATE cockpit.auftrag SET angenommen_am = now() WHERE id = $1', [id], () => senden(ZURUECKZIEHEN, werte));

      expect(antwort).toEqual({ status: 303, ort: `${DETAIL}?hinweis=auftrag-geaendert` });
      expect((await zeilen())[0]).toMatchObject({ angenommen: true, geloescht_von: null });
      expect(await seite(`${DETAIL}?hinweis=auftrag-geaendert`)).toContain('Der Stand des Auftrags hat sich inzwischen geändert');
    });

    it('jemand zieht zurück, während der Agent annimmt: zurückgezogen gewinnt', async () => {
      const id = await anlegen();

      const ergebnis = await waehrend('UPDATE cockpit.auftrag SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1', [id, ANNA.id], () => annehmen(id));

      expect(ergebnis).toBe('zurueckgezogen');
      expect((await zeilen())[0]).toMatchObject({ angenommen: false, geloescht_von: ANNA.id });
    });

    it('im freien Wettlauf gewinnt immer genau einer', async () => {
      for (let runde = 0; runde < 10; runde += 1) {
        const id = await anlegen(`runde-${String(runde)}`);
        const marke = await protokollMarke(pool);

        const [zurueck, angenommen] = await Promise.all([
          auftragZurueckziehen(pool, { modul: 'wissen', vorgangId: `runde-${String(runde)}` }, 'ticket', id, ANNA.id),
          annehmen(id),
        ]);

        expect(zurueck).toBe(angenommen !== 'ok');
        expect((await protokollSeit(pool, marke)).map((eintrag) => eintrag.art)).toEqual([zurueck ? 'auftrag_zurueckgezogen' : 'auftrag_angenommen']);
      }
    });
  });
});
