/**
 * Die Übersicht „Benachrichtigungen" (COPI-259) gegen eine echte PostgreSQL: Chat, Meldungen und ein Postfach in einer
 * Liste, die Filter, der Lesestand als Maßstab für „ungelesen", die Sichten je Rolle und die Seite `/benachrichtigungen`.
 *
 * Konten für die Fremdschlüssel sind Betriebs-Admins; die Rolle der Sicht steckt im Zugang (nie ein Konto mit Rolle
 * `betreuer` anlegen: der Unique-Index erlaubt nur eines). Läuft nur mit `TEST_DATABASE_URL`, legt eine eigene Tabelle
 * und View an und räumt alles am Ende ab.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import type { SitzungLesen } from '../src/auth/zwei-faktor-tor.js';
import { lesestandSetzen, teamKanal } from '../src/chat/nachricht-speicher.js';
import { modulEinspielen } from '../src/module/modul-speicher.js';
import { benachrichtigungenLesen, benachrichtigungFilterAus, type Benachrichtigung } from '../src/posteingang/benachrichtigungen.js';
import { standSetzen } from '../src/posteingang/posteingang-speicher.js';
import { buildApp } from '../src/server/app.js';
import { befundMelden } from '../src/status/befund-speicher.js';
import { betreuerDarf, betreuerZugriffeAbraeumen, chatLeeren, kontenLoeschen } from './hilfen.js';
import { viewZugangErstellen } from '../src/module/view-zugang.js';
import { testDatenbankUrl } from './testdatenbank.js';

const START = new Date('2026-12-01T08:00:00.000Z');
const GEHEIM = 'roh: IMAP-Passwort abgelaufen';
const MIT_FAKTOR: SitzungLesen = () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true });
const OHNE_FAKTOR: SitzungLesen = () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: false });
const KONTO = 'konto-benachrichtigung';

const BLOCK = [
  'kennung: benach-test',
  'menuename: "Kommunikation"',
  'ansicht: liste-detail',
  'view: v_modul_test_benach',
  'spalten:',
  '  - { name: absender, label: "Absender" }',
  '  - { name: zusammenfassung, label: "Worum es geht" }',
  '  - { name: eingang, label: "Eingang", format: zeitpunkt }',
  'rollen: [betreuer, betriebs_admin]',
  'eingriffe: []',
  'posteingang: { anriss: zusammenfassung, zeit: eingang }',
  '',
].join('\n');

function minuten(n: number): Date {
  return new Date(START.getTime() + n * 60_000);
}

function zugang(rolle: Rolle): Zugang {
  return { angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: KONTO };
}

describe.skipIf(!testDatenbankUrl)('Benachrichtigungen (echte Datenbank)', () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(`
      CREATE TABLE cockpit.benach_test_quelle (
        id              text        PRIMARY KEY,
        titel           text        NOT NULL,
        status          text        NOT NULL,
        absender        text        NOT NULL,
        zusammenfassung text        NOT NULL,
        eingang         timestamptz NOT NULL,
        aktualisiert_am timestamptz NOT NULL DEFAULT now()
      );
      CREATE VIEW cockpit.v_modul_test_benach AS
        SELECT id, titel, status, aktualisiert_am, absender, zusammenfassung, eingang FROM cockpit.benach_test_quelle;
    `);
  });

  async function abraeumen(): Promise<void> {
    await chatLeeren(pool);
    await betreuerZugriffeAbraeumen(pool);
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DELETE FROM cockpit.benach_test_quelle');
    await pool.query('DELETE FROM cockpit.befund');
    await pool.query('DELETE FROM cockpit.wache');
  }

  beforeEach(async () => {
    await abraeumen();
    await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Carla Conrad', 'carla-benach@example.org', true, 'betriebs_admin')`, [KONTO]);
    const eingespielt = await modulEinspielen(pool, { rohtext: BLOCK, akteur: 'konsole' });
    if (!eingespielt.ok) {
      throw new Error(eingespielt.grund);
    }
  });

  afterAll(async () => {
    await abraeumen();
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_test_benach; DROP TABLE IF EXISTS cockpit.benach_test_quelle;');
    await pool.end();
  });

  async function chat(inhalt: string, zeit: Date): Promise<number> {
    const kanal = await teamKanal(pool);
    const ergebnis = await pool.query<{ id: number }>(
      `INSERT INTO cockpit.nachricht (kanal_id, absender_art, inhalt, erstellt_am) VALUES ($1, 'agent', $2, $3) RETURNING id::int AS id`,
      [kanal.id, inhalt, zeit],
    );
    return ergebnis.rows[0]?.id ?? 0;
  }

  async function mail(id: string, titel: string, zeit: Date): Promise<void> {
    await pool.query(`INSERT INTO cockpit.benach_test_quelle (id, titel, status, absender, zusammenfassung, eingang) VALUES ($1, $2, 'gelb', 'a@example.org', 'Text', $3)`, [id, titel, zeit]);
  }

  async function befund(wache: string, kundensichtbar: boolean, zeit: Date, status: 'gelb' | 'gruen' = 'gelb'): Promise<void> {
    await befundMelden(pool, {
      wache,
      status,
      textIntern: GEHEIM,
      textKunde: kundensichtbar ? 'Das Zertifikat läuft bald ab.' : undefined,
      kundensichtbar,
      anzeigename: kundensichtbar ? 'Zertifikate' : undefined,
      taktSekunden: 900,
      quelle: 'admin-agent',
      jetzt: zeit,
    });
  }

  /** Alle Stände auf `START`: was später kommt, ist ungelesen. */
  async function staendeSetzen(): Promise<void> {
    await standSetzen(pool, KONTO, 'meldungen', START);
    await standSetzen(pool, KONTO, 'modul:benach-test', START);
  }

  async function lesen(rolle: Rolle, anfrage: Record<string, string> = {}, jetzt = minuten(60)): Promise<readonly Benachrichtigung[]> {
    return benachrichtigungenLesen(pool, viewZugangErstellen({ kern: pool }), zugang(rolle), benachrichtigungFilterAus(anfrage, jetzt), jetzt);
  }

  async function gemischtAnlegen(): Promise<void> {
    await staendeSetzen();
    await chat('Hallo Team', minuten(10));
    await mail('m1', 'Anfrage Relaunch', minuten(20));
    await befund('zertifikate', true, minuten(30));
  }

  it('mischt Chat, Postfach und Meldungen nach Zeit, neueste zuerst', async () => {
    await gemischtAnlegen();

    const liste = await lesen('betriebs_admin');

    expect(liste.map((eintrag) => [eintrag.art, eintrag.quelle, eintrag.modul])).toEqual([
      ['meldung', 'kern', undefined],
      ['nachricht', 'modul', 'benach-test'],
      ['nachricht', 'agent', undefined],
    ]);
    expect(liste.map((eintrag) => eintrag.href)).toEqual(['/meldungen', '/module/benach-test/m1?von=nachrichten', '/chat/team']);
    expect(liste[2]?.titel).toBe('Koordinator: Hallo Team');
    expect(liste[1]?.titel).toBe('Kommunikation: Anfrage Relaunch');
    expect(liste.every((eintrag) => eintrag.ungelesen)).toBe(true);
  });

  it('zeigt mit art=meldung nur Meldungen und mit art=nachricht Chat und Postfach', async () => {
    await gemischtAnlegen();

    expect((await lesen('betriebs_admin', { art: 'meldung' })).map((eintrag) => eintrag.art)).toEqual(['meldung']);
    expect((await lesen('betriebs_admin', { art: 'nachricht' })).map((eintrag) => eintrag.quelle)).toEqual(['modul', 'agent']);
  });

  it('filtert nach Quelle, Modul und Zeitraum', async () => {
    await gemischtAnlegen();

    expect((await lesen('betriebs_admin', { quelle: 'agent' })).map((eintrag) => eintrag.quelle)).toEqual(['agent']);
    expect((await lesen('betriebs_admin', { modul: 'benach-test' })).map((eintrag) => eintrag.quelle)).toEqual(['modul']);
    expect(await lesen('betriebs_admin', { modul: 'gibt-es-nicht' })).toEqual([]);
    expect((await lesen('betriebs_admin', { von: '2026-12-02' }, new Date('2026-12-03T00:00:00Z')))).toEqual([]);
    expect((await lesen('betriebs_admin', { von: '2026-12-01', bis: '2026-12-01' }, new Date('2026-12-03T00:00:00Z')))).toHaveLength(3);
  });

  it('richtet „ungelesen" nach dem Lesestand jeder Quelle', async () => {
    const erste = await chat('Schon gelesen', minuten(5));
    await gemischtAnlegen();
    await lesestandSetzen(pool, KONTO, (await teamKanal(pool)).id, erste);
    await standSetzen(pool, KONTO, 'meldungen', minuten(40));
    await standSetzen(pool, KONTO, 'modul:benach-test', minuten(15));

    const alle = await lesen('betriebs_admin');
    const ungelesen = await lesen('betriebs_admin', { status: 'ungelesen' });
    const gelesen = await lesen('betriebs_admin', { status: 'gelesen' });

    expect(alle.map((eintrag) => eintrag.ungelesen)).toEqual([false, true, true, false]);
    expect(ungelesen.map((eintrag) => eintrag.titel)).toEqual(['Kommunikation: Anfrage Relaunch', 'Koordinator: Hallo Team']);
    expect(gelesen.map((eintrag) => eintrag.quelle)).toEqual(['kern', 'agent']);
  });

  it('zählt eine grüne Meldung nie als ungelesen, wie die Zahl an der Glocke', async () => {
    await staendeSetzen();
    await befund('zertifikate', true, minuten(30), 'gruen');
    await befund('rechnung', true, minuten(31));

    const ungelesen = await lesen('betriebs_admin', { status: 'ungelesen' });
    const gelesen = await lesen('betriebs_admin', { status: 'gelesen' });

    expect(ungelesen).toHaveLength(1);
    expect(ungelesen[0]?.zeit).toEqual(minuten(31));
    expect(gelesen).toHaveLength(1);
    expect(gelesen[0]?.zeit).toEqual(minuten(30));
  });

  it('zeigt der Kundensicht nur kundensichtbare Meldungen im Klartext', async () => {
    await staendeSetzen();
    await befund('zertifikate', true, minuten(30));
    await befund('intern', false, minuten(31));

    const kunde = await lesen('betrieb_mitarbeiter', { art: 'meldung' });
    const betreuer = await lesen('betreuer', { art: 'meldung' });

    expect(kunde.map((eintrag) => eintrag.titel)).toEqual(['Zertifikate: Das Zertifikat läuft bald ab.']);
    expect(JSON.stringify(kunde)).not.toContain(GEHEIM);
    expect(betreuer).toHaveLength(2);
    expect(JSON.stringify(betreuer)).toContain(GEHEIM);
  });

  it('lässt ein Fachmodul-Postfach für den Betreuer ohne Freigabe weg', async () => {
    await staendeSetzen();
    await mail('m1', 'Anfrage', minuten(20));

    expect(await lesen('betreuer', { art: 'nachricht', quelle: 'modul' })).toEqual([]);
    expect(await lesen('betrieb_mitarbeiter', { quelle: 'modul' })).toEqual([]);
    expect(await lesen('betriebs_admin', { quelle: 'modul' })).toHaveLength(1);

    await betreuerDarf(pool, 'benach-test', 'lesen');

    expect(await lesen('betreuer', { quelle: 'modul' })).toHaveLength(1);
  });

  it('ist ohne Sitzung samt zweitem Faktor leer und schreibt keinen Lesestand', async () => {
    await mail('m1', 'Anfrage', minuten(20));
    const ohne: Zugang = { angemeldet: true, rolle: 'betriebs_admin', zweiterFaktorAktiv: false, benutzerId: KONTO };

    expect(await benachrichtigungenLesen(pool, viewZugangErstellen({ kern: pool }), ohne, benachrichtigungFilterAus({}, minuten(60)), minuten(60))).toEqual([]);
    expect((await pool.query('SELECT 1 FROM cockpit.posteingang_stand')).rowCount).toBe(0);
  });

  describe('Seite /benachrichtigungen', () => {
    function appBauen(sitzungLesen: SitzungLesen, wer: Zugang): FastifyInstance {
      return buildApp({ nodeEnv: 'test' }, { pool, jetzt: () => minuten(60), sitzungLesen, zugangLesen: () => Promise.resolve(wer) });
    }

    it('leitet ein Konto ohne zweiten Faktor ins Tor', async () => {
      const app = appBauen(OHNE_FAKTOR, { angemeldet: true, rolle: 'betriebs_admin', zweiterFaktorAktiv: false, benutzerId: KONTO });
      try {
        const antwort = await app.inject({ method: 'GET', url: '/benachrichtigungen' });
        expect(antwort.statusCode).toBe(303);
        expect(antwort.headers.location).toBe('/zwei-faktor');
      } finally {
        await app.close();
      }
    });

    it('zeigt die Liste, filtert per Querystring, escaped Fremdtext und setzt keinen Lesestand', async () => {
      await gemischtAnlegen();
      await mail('m2', '<b>Böse</b> https://boese.example.org', minuten(25));
      const vorher = (await pool.query('SELECT quelle, gelesen_bis FROM cockpit.posteingang_stand ORDER BY quelle')).rows;
      const app = appBauen(MIT_FAKTOR, zugang('betriebs_admin'));
      try {
        const alle = await app.inject({ method: 'GET', url: '/benachrichtigungen' });
        const nurMeldung = await app.inject({ method: 'GET', url: '/benachrichtigungen?art=meldung' });

        expect(alle.statusCode).toBe(200);
        expect(alle.headers['cache-control']).toBe('no-store');
        expect(alle.body).toContain('Anfrage Relaunch');
        expect(alle.body).toContain('&lt;b&gt;Böse&lt;/b&gt; https://boese.example.org');
        expect(alle.body).not.toContain('<b>Böse');
        expect(alle.body).not.toContain('href="https://boese.example.org"');
        expect(alle.body).toContain('href="/chat/team"');
        expect(nurMeldung.body).toContain('Zertifikat läuft bald ab');
        expect(nurMeldung.body).not.toContain('Anfrage Relaunch');
        expect((await pool.query('SELECT quelle, gelesen_bis FROM cockpit.posteingang_stand ORDER BY quelle')).rows).toEqual(vorher);
      } finally {
        await app.close();
      }
    });

    it('nennt ohne Treffer den Leerzustand, gefiltert und ungefiltert', async () => {
      const app = appBauen(MIT_FAKTOR, zugang('betriebs_admin'));
      try {
        const gefiltert = await app.inject({ method: 'GET', url: '/benachrichtigungen?status=ungelesen' });
        const leer = await app.inject({ method: 'GET', url: '/benachrichtigungen' });
        expect(gefiltert.statusCode).toBe(200);
        expect(gefiltert.body).toContain('Keine passenden Benachrichtigungen');
        expect(gefiltert.body).toContain('Zurücksetzen');
        expect(leer.body).toContain('Keine Benachrichtigungen');
      } finally {
        await app.close();
      }
    });
  });
});
