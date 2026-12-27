/**
 * Weitere Betreuer-Personen (COPI-259, E4) gegen die echte Datenbank, mit echten Sitzungen: Index und Trigger, Zugang bei
 * Ablauf und Sperre (die Sitzung bleibt, der Zugang nicht), Einladung nur durch den Hauptbetreuer, Einlösen samt
 * Sicherheitsmail, Sperren durch den Betriebs-Admin.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { zugangsZustandLesen } from '../src/auth/berechtigung.js';
import { betreuerUebergeben } from '../src/auth/betreuer.js';
import { einladungAnlegen } from '../src/auth/einladung-speicher.js';
import { BetreuerEinladungFehler, betreuerEinladen, betreuerPersonenLesen, betreuerSperren } from '../src/auth/betreuer-personen.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { zustellungenAbwarten } from '../src/ereignisse/melden.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';
import { buildApp } from '../src/server/app.js';
import { betreuungZuruecksetzen, ereignisseAbraeumen, FORMULAR_KOPF, formular, kontenLoeschen, kontoEinrichten, protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const HERKUNFT = { host: 'localhost:3000', origin: BASIS_URL };
const SYSTEM = '/verwaltung/system/betreuung';
const BETRIEB = '/verwaltung/betrieb/betreuung';
const TAG = 24 * 60 * 60 * 1000;

type Wer = 'haupt' | 'weitere' | 'admin' | 'mitarbeiter';

describe.skipIf(!testDatenbankUrl)('Weitere Betreuer (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let appBetreiber: FastifyInstance;
  let einrichtung: FastifyInstance;
  const gesendet: Nachricht[] = [];
  const cookies: Record<Wer, string> = { haupt: '', weitere: '', admin: '', mitarbeiter: '' };
  const ids: Record<Wer, string> = { haupt: '', weitere: '', admin: '', mitarbeiter: '' };

  const versand: Mailversand = {
    senden: (nachricht) => {
      gesendet.push(nachricht);
      return Promise.resolve();
    },
  };

  const jetzt = (): Date => new Date();

  async function personZuruecksetzen(): Promise<void> {
    await pool.query('DELETE FROM cockpit.betreuer_person');
    await pool.query('UPDATE cockpit.session SET "createdAt" = now()');
    for (const tabelle of ['session', 'account']) {
      await pool.query(`DELETE FROM cockpit.${tabelle} WHERE "userId" IN (SELECT id FROM cockpit."user" WHERE email LIKE 'neu-%' OR geloescht_email LIKE 'neu-%')`);
    }
    await ereignisseAbraeumen(pool);
    await pool.query(`DELETE FROM cockpit."user" WHERE email LIKE 'neu-%' OR geloescht_email LIKE 'neu-%'`);
    await pool.query('DELETE FROM cockpit.einladung');
    await pool.query(`INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von) VALUES ($1, $2)`, [ids.weitere, ids.haupt]);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, versand });
    appBetreiber = buildApp({ nodeEnv: 'test', betreiberInstanz: true }, { auth, pool, basisUrl: BASIS_URL, versand });
    einrichtung = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    await app.ready();
    const rollen: Record<Wer, string> = { haupt: 'betreuer', weitere: 'betreuer', admin: 'betriebs_admin', mitarbeiter: 'betrieb_mitarbeiter' };
    for (const wer of Object.keys(cookies) as Wer[]) {
      const konto = await kontoEinrichten(einrichtung, auth, { email: `${wer}@example.org`, passwort: PASSWORT, name: wer, mitZweitemFaktor: true });
      cookies[wer] = konto.cookie;
      ids[wer] = konto.id;
      await pool.query(`UPDATE cockpit."user" SET rolle = $2, betreuer_art = $3 WHERE id = $1`, [konto.id, rollen[wer], wer === 'weitere' ? 'weitere' : null]);
    }
  }, 90_000);

  beforeEach(async () => {
    gesendet.length = 0;
    await personZuruecksetzen();
  });

  afterAll(async () => {
    await Promise.all([app.close(), appBetreiber.close(), einrichtung.close()]);
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    await pool.end();
  });

  const seite = (wer: Wer, url: string, instanz = app) => instanz.inject({ method: 'GET', url, headers: { cookie: cookies[wer] } });
  const senden = (wer: Wer, url: string, felder: Record<string, string> = {}, kopf: Record<string, string> = HERKUNFT, instanz = app) =>
    instanz.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf, cookie: cookies[wer] }, payload: formular(felder) });

  async function personAendern(satz: string, werte: unknown[] = []): Promise<void> {
    await pool.query(`UPDATE cockpit.betreuer_person SET ${satz} WHERE benutzer_id = $1`, [ids.weitere, ...werte]);
  }

  describe('Index und Trigger', () => {
    it('lässt keinen zweiten Hauptbetreuer zu, weder neu noch durch Befördern', async () => {
      await pool.query(`INSERT INTO cockpit."user" (id, email, name, "emailVerified", "createdAt", "updatedAt", rolle) VALUES ('neu-a', 'neu-a@example.org', 'A', true, now(), now(), 'betrieb_mitarbeiter')`);

      await expect(pool.query(`UPDATE cockpit."user" SET rolle = 'betreuer' WHERE id = 'neu-a'`)).rejects.toThrow(/user_hoechstens_ein_hauptbetreuer/);
      await expect(pool.query(`UPDATE cockpit."user" SET betreuer_art = 'haupt' WHERE id = $1`, [ids.weitere])).rejects.toThrow(/user_hoechstens_ein_hauptbetreuer/);
    });

    it('lässt weitere Betreuer neben dem Hauptbetreuer zu, beliebig viele', async () => {
      await pool.query(`INSERT INTO cockpit."user" (id, email, name, "emailVerified", "createdAt", "updatedAt", rolle, betreuer_art) VALUES ('neu-b', 'neu-b@example.org', 'B', true, now(), now(), 'betreuer', 'weitere')`);

      const art = await pool.query<{ betreuer_art: string }>(`SELECT betreuer_art FROM cockpit."user" WHERE rolle = 'betreuer' ORDER BY betreuer_art`);
      expect(art.rows.map((zeile) => zeile.betreuer_art)).toEqual(['haupt', 'weitere', 'weitere']);
    });

    it('leitet die Art ab: ohne Angabe ist ein Betreuer der Hauptbetreuer, jede andere Rolle hat keine Art', async () => {
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = $1`, [ids.weitere]);
      const art = await pool.query<{ betreuer_art: string | null }>(`SELECT betreuer_art FROM cockpit."user" WHERE id = $1`, [ids.weitere]);
      expect(art.rows[0]?.betreuer_art).toBeNull();
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betreuer', betreuer_art = 'weitere' WHERE id = $1`, [ids.weitere]);
    });

    it('lässt einen weiteren Betreuer herabstufen, den Hauptbetreuer aber nicht', async () => {
      await expect(pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = $1`, [ids.haupt])).rejects.toThrow(/betreuer_bleibt_bestehen/);
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = $1`, [ids.weitere]);
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betreuer', betreuer_art = 'weitere' WHERE id = $1`, [ids.weitere]);
    });

    it('lässt den aktivierten Hauptbetreuer auch in zwei Schritten (erst Art, dann Rolle) nicht herabstufen', async () => {
      await expect(pool.query(`UPDATE cockpit."user" SET betreuer_art = 'weitere' WHERE id = $1`, [ids.haupt])).rejects.toThrow(/betreuer_bleibt_bestehen/);
      await expect(pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter', betreuer_art = NULL WHERE id = $1`, [ids.haupt])).rejects.toThrow(/betreuer_bleibt_bestehen/);

      expect((await zugangsZustandLesen(pool, ids.haupt)).betreuerArt).toBe('haupt');
    });

    it('sperrt eine Person nur einmal und hält danach auch den Ablauf fest', async () => {
      await personAendern('gesperrt_am = now(), gesperrt_von = $2', [ids.haupt]);

      await expect(personAendern('gesperrt_am = now(), gesperrt_von = $2', [ids.admin])).rejects.toThrow(/betreuer_person_nur_sperre/);
      await expect(personAendern(`gueltig_bis = now() + interval '1 day'`)).rejects.toThrow(/betreuer_person_nur_sperre/);
      await expect(personAendern('gesperrt_am = NULL, gesperrt_von = NULL')).rejects.toThrow(/betreuer_person_nur_sperre/);
    });

    it('lässt einen Ablauf zu, solange die Person nicht gesperrt ist, aber nie eine andere Spalte', async () => {
      await personAendern(`gueltig_bis = now() + interval '1 day'`);
      await expect(personAendern('eingeladen_von = $2', [ids.admin])).rejects.toThrow(/betreuer_person_nur_sperre/);
    });

    it('nimmt in der Einladung die Rolle betreuer nur mit Ablauf-Spalte für Betreuer', async () => {
      await expect(
        pool.query(`INSERT INTO cockpit.einladung (email, token_hash, ablauf_am, rolle, gueltig_bis) VALUES ('x@example.org', 'h1', now(), 'betrieb_mitarbeiter', now())`),
      ).rejects.toThrow(/einladung_gueltig_bis_nur_betreuer/);
    });
  });

  describe('Zugang bei Ablauf und Sperre (Review Focus 3)', () => {
    it('gilt für den Hauptbetreuer und einen weiteren Betreuer ohne Ablauf', async () => {
      expect(await zugangsZustandLesen(pool, ids.haupt)).toEqual({ rolle: 'betreuer', zweiterFaktorAktiv: true, betreuerArt: 'haupt' });
      expect(await zugangsZustandLesen(pool, ids.weitere)).toEqual({ rolle: 'betreuer', zweiterFaktorAktiv: true, betreuerArt: 'weitere' });
    });

    it('gilt für einen weiteren Betreuer bis zum Ablauf, danach hat er keinen Zugang', async () => {
      await personAendern(`gueltig_bis = now() + interval '1 hour'`);
      expect((await zugangsZustandLesen(pool, ids.weitere)).rolle).toBe('betreuer');

      await personAendern(`gueltig_bis = now() - interval '1 second'`);
      expect(await zugangsZustandLesen(pool, ids.weitere)).toEqual({ rolle: undefined, zweiterFaktorAktiv: false });
    });

    it('gibt einem gesperrten weiteren Betreuer keinen Zugang, Sitzung bleibt, Rechte weg', async () => {
      expect((await seite('weitere', SYSTEM)).statusCode).toBe(200);
      const sitzungen = async () => (await pool.query('SELECT 1 FROM cockpit.session WHERE "userId" = $1', [ids.weitere])).rowCount;
      expect(await sitzungen()).toBe(1);

      expect(await betreuerSperren(pool, { benutzerId: ids.weitere, von: ids.admin })).toBe('gesperrt');

      expect(await sitzungen()).toBe(1);
      expect(await zugangsZustandLesen(pool, ids.weitere)).toEqual({ rolle: undefined, zweiterFaktorAktiv: false });
      expect((await seite('weitere', SYSTEM)).statusCode).not.toBe(200);
      expect((await seite('weitere', '/verwaltung')).statusCode).not.toBe(200);
      expect((await seite('haupt', SYSTEM)).statusCode).toBe(200);
    });

    it('gibt einem abgelaufenen weiteren Betreuer mit offener Sitzung keinen Zugang', async () => {
      await personAendern(`gueltig_bis = now() - interval '1 minute'`);

      expect((await seite('weitere', SYSTEM)).statusCode).not.toBe(200);
    });

    it('gibt einem weiteren Betreuer ohne Zeile in betreuer_person keinen Zugang (im Zweifel zu)', async () => {
      await pool.query('DELETE FROM cockpit.betreuer_person');

      expect(await zugangsZustandLesen(pool, ids.weitere)).toEqual({ rolle: undefined, zweiterFaktorAktiv: false });
    });
  });

  describe('einladen und sperren im Speicher', () => {
    it('lädt nur der Hauptbetreuer ein: Einladung mit Rolle betreuer und Ablauf, Protokoll mit dem Ablauf als Zahl', async () => {
      const marke = await protokollMarke(pool);
      const bis = new Date(Date.now() + 30 * TAG);

      await betreuerEinladen(pool, { email: 'Neu-A@Example.org', gueltigBis: bis, von: ids.haupt }, jetzt());

      const zeile = await pool.query<{ rolle: string; email: string; gueltig_bis: Date }>(`SELECT rolle, email, gueltig_bis FROM cockpit.einladung WHERE verbraucht_am IS NULL`);
      expect(zeile.rows).toEqual([{ rolle: 'betreuer', email: 'neu-a@example.org', gueltig_bis: bis }]);
      const protokoll = await protokollSeit(pool, marke);
      expect(protokoll.map((eintrag) => eintrag.art)).toEqual(['einladung_erzeugt', 'betreuer_eingeladen']);
      expect(protokoll[1]?.einzelheiten.bis).toBe(Math.floor(bis.getTime() / 1000));
    });

    it.each(['weitere', 'admin', 'mitarbeiter'] as const)('lehnt die Einladung von %s ab, ohne Zeile', async (wer) => {
      await expect(betreuerEinladen(pool, { email: 'neu-b@example.org', gueltigBis: undefined, von: ids[wer] }, jetzt())).rejects.toMatchObject({ grund: 'nicht-hauptbetreuer' });
      expect((await pool.query('SELECT 1 FROM cockpit.einladung')).rowCount).toBe(0);
    });

    it('lehnt einen Ablauf in der Vergangenheit ab', async () => {
      const aufruf = betreuerEinladen(pool, { email: 'neu-c@example.org', gueltigBis: new Date(Date.now() - 1000), von: ids.haupt }, jetzt());

      await expect(aufruf).rejects.toBeInstanceOf(BetreuerEinladungFehler);
      await expect(aufruf).rejects.toMatchObject({ grund: 'ablauf-vergangen' });
    });

    it('sperrt einmal, mit Protokoll, und meldet das zweite Mal schon gesperrt', async () => {
      const marke = await protokollMarke(pool);

      expect(await betreuerSperren(pool, { benutzerId: ids.weitere, von: ids.admin })).toBe('gesperrt');
      expect(await betreuerSperren(pool, { benutzerId: ids.weitere, von: ids.admin })).toBe('schon-gesperrt');

      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'betreuer_gesperrt', akteur: ids.admin, ziel: ids.weitere, einzelheiten: {} }]);
    });

    it.each(['haupt', 'admin', 'gibt-es-nicht'])('sperrt %s nicht (neutral unbekannt) und ändert nichts', async (ziel) => {
      const marke = await protokollMarke(pool);

      expect(await betreuerSperren(pool, { benutzerId: ids[ziel as Wer] ?? ziel, von: ids.admin })).toBe('unbekannt');

      expect(await protokollSeit(pool, marke)).toEqual([]);
      expect((await zugangsZustandLesen(pool, ids.haupt)).rolle).toBe('betreuer');
    });

    it('sperrt nie das eigene Konto', async () => {
      expect(await betreuerSperren(pool, { benutzerId: ids.weitere, von: ids.weitere })).toBe('unbekannt');
      expect((await zugangsZustandLesen(pool, ids.weitere)).rolle).toBe('betreuer');
    });

    it('liest den Hauptbetreuer zuerst, dann die weiteren, mit Ablauf und Sperre', async () => {
      await personAendern(`gueltig_bis = now() + interval '5 days'`);

      const personen = await betreuerPersonenLesen(pool);

      expect(personen.map((person) => [person.benutzerId, person.art, person.gueltigBis !== undefined])).toEqual([
        [ids.haupt, 'haupt', false],
        [ids.weitere, 'weitere', true],
      ]);
    });
  });

  describe('die Seite Betreuer-Personen', () => {
    it('zeigt dem Hauptbetreuer Liste und Einladung', async () => {
      const antwort = await seite('haupt', SYSTEM);

      expect(antwort.statusCode).toBe(200);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body).toContain('weitere@example.org');
      expect(antwort.body).toContain(`action="${SYSTEM}/einladen"`);
    });

    it('zeigt einem weiteren Betreuer die Liste ohne Einladung und ohne Knöpfe', async () => {
      const antwort = await seite('weitere', SYSTEM);

      expect(antwort.statusCode).toBe(200);
      expect(antwort.body).toContain('haupt@example.org');
      expect(antwort.body).not.toContain('/einladen"');
      expect(antwort.body).not.toContain('/sperren"');
    });

    it.each(['admin', 'mitarbeiter'] as const)('antwortet %s mit der neutralen 404', async (wer) => {
      expect((await seite(wer, SYSTEM)).statusCode).toBe(404);
      expect((await senden(wer, `${SYSTEM}/einladen`, { email: 'neu-d@example.org' })).statusCode).toBe(404);
    });

    it('verlinkt sie in der Verwaltung nur für Betreuer-Personen', async () => {
      expect((await seite('haupt', '/verwaltung')).body).toContain(`href="${SYSTEM}"`);
      expect((await seite('weitere', '/verwaltung')).body).toContain(`href="${SYSTEM}"`);
      expect((await seite('admin', '/verwaltung')).body).not.toContain(`href="${SYSTEM}"`);
    });
  });

  describe('Einladung durch den Hauptbetreuer', () => {
    async function einladen(felder: Record<string, string>, wer: Wer = 'haupt') {
      return senden(wer, `${SYSTEM}/einladen`, felder);
    }

    it('verschickt die Einladung, 303 zurück, mit Link und Ablauf in der Zeile', async () => {
      const antwort = await einladen({ email: 'neu-e@example.org', bis: '2099-12-31' });

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(`${SYSTEM}?einladung=verschickt#einladen-titel`);
      expect(gesendet.map((mail) => mail.an)).toEqual(['neu-e@example.org']);
      expect(gesendet[0]?.text).toMatch(/http:\/\/localhost:3000\/einladung\/[A-Za-z0-9_-]{43}/);
      const zeile = await pool.query<{ gueltig_bis: Date }>(`SELECT gueltig_bis FROM cockpit.einladung WHERE email = 'neu-e@example.org'`);
      expect(zeile.rows[0]?.gueltig_bis.toISOString()).toBe('2099-12-31T23:00:00.000Z');
    });

    it('weist einen weiteren Betreuer ab, ohne Einladung und ohne Mail', async () => {
      const antwort = await einladen({ email: 'neu-f@example.org' }, 'weitere');

      expect(antwort.statusCode).toBe(404);
      expect(gesendet).toEqual([]);
      expect((await pool.query('SELECT 1 FROM cockpit.einladung')).rowCount).toBe(0);
    });

    it('weist eine fremde Herkunft ab', async () => {
      const antwort = await senden('haupt', `${SYSTEM}/einladen`, { email: 'neu-g@example.org' }, { host: 'localhost:3000', origin: 'http://boese.example' });

      expect(antwort.statusCode).toBe(403);
      expect(gesendet).toEqual([]);
    });

    it.each([
      [{ email: 'keine-adresse' }, 'adresse'],
      [{ email: 'neu-h@example.org', bis: '2020-01-01' }, 'ablauf'],
      [{ email: 'neu-h@example.org', bis: 'morgen' }, 'ablauf'],
      [{ email: 'neu-h@example.org', bis: '2099-02-31' }, 'ablauf'],
      [{ email: 'admin@example.org' }, 'vorhanden'],
    ])('lehnt %j mit dem Hinweis %s ab, ohne Einladung', async (felder, hinweis) => {
      const antwort = await einladen(felder);

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(`${SYSTEM}?einladung=${hinweis}#einladen-titel`);
      expect(gesendet).toEqual([]);
      expect((await pool.query('SELECT 1 FROM cockpit.einladung')).rowCount).toBe(0);
    });

    it('verlangt eine frische Anmeldung', async () => {
      await pool.query(`UPDATE cockpit.session SET "createdAt" = now() - interval '16 minutes' WHERE "userId" = $1`, [ids.haupt]);

      const antwort = await einladen({ email: 'neu-i@example.org' });

      expect(antwort.statusCode).toBe(403);
      expect(antwort.body).toContain('Bitte bestätigen Sie, dass Sie es sind');
      expect(gesendet).toEqual([]);
    });

    it('bietet im allgemeinen Einladungsformular nie die Rolle betreuer an und lehnt sie ab', async () => {
      const formularSeite = await seite('haupt', '/einladung');
      expect(formularSeite.body).not.toContain('value="betreuer"');

      const antwort = await senden('haupt', '/einladung', { email: 'neu-j@example.org', rolle: 'betreuer' });

      expect(antwort.statusCode).toBe(404);
      expect((await pool.query('SELECT 1 FROM cockpit.einladung')).rowCount).toBe(0);
    });
  });

  describe('Einlösen', () => {
    async function eingeladen(bis?: string): Promise<string> {
      await senden('haupt', `${SYSTEM}/einladen`, { email: 'neu-k@example.org', ...(bis ? { bis } : {}) });
      const token = /einladung\/([A-Za-z0-9_-]{43})/.exec(gesendet[0]?.text ?? '')?.[1] ?? '';
      gesendet.length = 0;
      return token;
    }

    it('legt einen weiteren Betreuer mit Ablauf an, schreibt das Protokoll und mailt allen Betriebs-Admins', async () => {
      const token = await eingeladen('2099-12-31');
      const marke = await protokollMarke(pool);

      const antwort = await app.inject({
        method: 'POST',
        url: `/einladung/${token}`,
        headers: FORMULAR_KOPF,
        payload: formular({ name: 'Neue Person', passwort: PASSWORT, passwortWiederholung: PASSWORT }),
      });

      expect(antwort.statusCode).toBe(303);
      const konto = await pool.query<{ id: string; rolle: string; betreuer_art: string }>(`SELECT id, rolle, betreuer_art FROM cockpit."user" WHERE email = 'neu-k@example.org'`);
      expect(konto.rows[0]).toMatchObject({ rolle: 'betreuer', betreuer_art: 'weitere' });
      const person = await pool.query<{ eingeladen_von: string; gueltig_bis: Date }>('SELECT eingeladen_von, gueltig_bis FROM cockpit.betreuer_person WHERE benutzer_id = $1', [konto.rows[0]?.id]);
      expect(person.rows[0]?.eingeladen_von).toBe(ids.haupt);
      expect(person.rows[0]?.gueltig_bis.toISOString()).toBe('2099-12-31T23:00:00.000Z');
      expect((await protokollSeit(pool, marke)).map((eintrag) => eintrag.art)).toEqual(['einladung_eingeloest', 'konto_angelegt']);
      await zustellungenAbwarten();
      expect(gesendet.map((mail) => mail.an)).toEqual(['admin@example.org']);
      expect(gesendet[0]?.betreff).toBe('Neue Person in der Betreuung');
      expect(gesendet[0]?.text).toContain('Neue Person');
      expect(gesendet[0]?.text + (gesendet[0]?.html ?? '')).not.toContain('neu-k@example.org');
      expect(await zugangsZustandLesen(pool, konto.rows[0]?.id ?? '')).toMatchObject({ rolle: 'betreuer', zweiterFaktorAktiv: false });
    });

    it('nimmt das Konto zurück, wenn die Betreuer-Rolle nicht vergeben werden kann (Einladung ohne Absender)', async () => {
      const token = (await einladungAnlegen(pool, 'neu-l@example.org', undefined, 'betreuer', { akteur: 'konsole' })).token;

      const antwort = await app.inject({ method: 'POST', url: `/einladung/${token}`, headers: FORMULAR_KOPF, payload: formular({ name: 'Neue Person', passwort: PASSWORT, passwortWiederholung: PASSWORT }) });

      expect(antwort.statusCode).toBe(500);
      const konto = await pool.query<{ rolle: string; geloescht_am: Date | null }>(`SELECT rolle, geloescht_am FROM cockpit."user" WHERE id IN (SELECT id FROM cockpit."user" WHERE geloescht_email = 'neu-l@example.org')`);
      expect(konto.rows).toHaveLength(1);
      expect(konto.rows[0]?.geloescht_am).not.toBeNull();
      expect((await pool.query(`SELECT 1 FROM cockpit.betreuer_person WHERE benutzer_id IN (SELECT id FROM cockpit."user" WHERE geloescht_email = 'neu-l@example.org')`)).rowCount).toBe(0);
    });

    it('lässt sich das Token nur einmal einlösen und hält keinen zweiten Betreuer-Account bereit', async () => {
      const token = await eingeladen();
      const einloesen = () =>
        app.inject({ method: 'POST', url: `/einladung/${token}`, headers: FORMULAR_KOPF, payload: formular({ name: 'Neue Person', passwort: PASSWORT, passwortWiederholung: PASSWORT }) });

      expect((await einloesen()).statusCode).toBe(303);
      expect((await einloesen()).statusCode).toBe(404);
      expect((await pool.query(`SELECT 1 FROM cockpit."user" WHERE email = 'neu-k@example.org'`)).rowCount).toBe(1);
    });
  });

  describe('Sperren durch den Hauptbetreuer und Einladungen gesperrter Absender (Review I2)', () => {
    const einloesen = (token: string) =>
      app.inject({ method: 'POST', url: `/einladung/${token}`, headers: FORMULAR_KOPF, payload: formular({ name: 'Neue Person', passwort: PASSWORT, passwortWiederholung: PASSWORT }) });
    const kontoDa = async (email: string) => ((await pool.query('SELECT 1 FROM cockpit."user" WHERE email = $1', [email])).rowCount ?? 0) > 0;

    /** Ohne aktiven Betriebs-Admin (F1N): nur dann gilt eine Betriebs-Admin-Einladung der Betreuung überhaupt. */
    async function ohneAdmin<T>(arbeit: () => Promise<T>): Promise<T> {
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = $1`, [ids.admin]);
      try {
        return await arbeit();
      } finally {
        await pool.query(`UPDATE cockpit."user" SET rolle = 'betriebs_admin' WHERE id = $1`, [ids.admin]);
      }
    }

    it('zeigt dem Hauptbetreuer „Sperren“ bei einer weiteren Person, nie bei sich selbst', async () => {
      const html = (await seite('haupt', SYSTEM)).body;

      expect(html).toContain(`href="${SYSTEM}/personen/${ids.weitere}/sperren"`);
      expect(html).not.toContain(`action="${SYSTEM}/personen/`);
      expect(html).not.toContain(`/personen/${ids.haupt}/sperren`);
    });

    it('lässt den Hauptbetreuer eine weitere Person sperren; die Betriebs-Admins bekommen die Sicherheitsmail', async () => {
      const marke = await protokollMarke(pool);

      const antwort = await senden('haupt', `${SYSTEM}/personen/${ids.weitere}/sperren`);
      await zustellungenAbwarten();

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(`${SYSTEM}?person=gesperrt#personen-titel`);
      expect((await seite('weitere', SYSTEM)).statusCode).not.toBe(200);
      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'betreuer_gesperrt', akteur: ids.haupt, ziel: ids.weitere, einzelheiten: {} }]);
      expect(gesendet.map((mail) => [mail.an, mail.betreff])).toEqual([['admin@example.org', 'Betreuer-Person gesperrt']]);
      expect(gesendet[0]?.text).toContain('„weitere“');
      expect((await seite('haupt', `${SYSTEM}?person=gesperrt`)).body).toContain('Die Person ist gesperrt');
    });

    it('sperrt nie den Hauptbetreuer selbst; andere erreichen die Route nicht', async () => {
      expect((await senden('haupt', `${SYSTEM}/personen/${ids.haupt}/sperren`)).headers.location).toBe(`${SYSTEM}?person=unbekannt#personen-titel`);
      for (const wer of ['weitere', 'admin', 'mitarbeiter'] as const) {
        expect((await senden(wer, `${SYSTEM}/personen/${ids.weitere}/sperren`)).statusCode, wer).toBe(404);
      }
      expect((await zugangsZustandLesen(pool, ids.weitere)).rolle).toBe('betreuer');
    });

    it('löst eine offene Betriebs-Admin-Einladung der gesperrten Person nicht mehr ein: 403, nichts angelegt', async () => {
      await ohneAdmin(async () => {
        const vorher = (await einladungAnlegen(pool, 'neu-n@example.org', ids.weitere, 'betriebs_admin')).token;
        const nachher = (await einladungAnlegen(pool, 'neu-o@example.org', ids.weitere, 'betriebs_admin')).token;
        expect((await einloesen(vorher)).statusCode).toBe(303);

        expect((await senden('haupt', `${SYSTEM}/personen/${ids.weitere}/sperren`)).statusCode).toBe(303);
        const antwort = await einloesen(nachher);

        expect(antwort.statusCode).toBe(403);
        expect(antwort.body).toContain('darf sie nicht mehr ausstellen');
        expect(await kontoDa('neu-o@example.org')).toBe(false);
        expect((await pool.query(`SELECT 1 FROM cockpit.einladung WHERE email = 'neu-o@example.org' AND verbraucht_am IS NULL`)).rowCount).toBe(1);
      });
    });

    it('löst eine Einladung des bisherigen Hauptbetreuers nach der Übergabe nicht mehr ein', async () => {
      const betreuer = (await betreuerEinladen(pool, { email: 'neu-p@example.org', gueltigBis: undefined, von: ids.haupt }, jetzt())).token;
      const admin = await ohneAdmin(async () => (await einladungAnlegen(pool, 'neu-q@example.org', ids.haupt, 'betriebs_admin')).token);
      await betreuerUebergeben(pool, { an: ids.weitere, akteur: 'konsole' });
      try {
        for (const [token, email] of [[betreuer, 'neu-p@example.org'], [admin, 'neu-q@example.org']] as const) {
          const antwort = await ohneAdmin(() => einloesen(token));
          expect(antwort.statusCode, email).toBe(403);
          expect(antwort.body).toContain('darf sie nicht mehr ausstellen');
          expect(await kontoDa(email)).toBe(false);
        }
      } finally {
        await betreuungZuruecksetzen(pool, ids.haupt, ids.weitere);
      }
    });

    it('löst eine Mitarbeiter-Einladung, die die gesperrte Person als Vertretung verschickt hat, nicht mehr ein (N2)', async () => {
      const token = (await einladungAnlegen(pool, 'neu-r@example.org', ids.weitere, 'betrieb_mitarbeiter')).token;

      expect((await senden('haupt', `${SYSTEM}/personen/${ids.weitere}/sperren`)).statusCode).toBe(303);
      const antwort = await einloesen(token);

      expect(antwort.statusCode).toBe(403);
      expect(antwort.body).toContain('darf sie nicht mehr ausstellen');
      expect(await kontoDa('neu-r@example.org')).toBe(false);
    });

    it('löst eine Betreuer-Einladung des bisherigen Hauptbetreuers auch dann nicht ein, wenn er als weitere Person bleibt (N4)', async () => {
      const token = (await betreuerEinladen(pool, { email: 'neu-s@example.org', gueltigBis: undefined, von: ids.haupt }, jetzt())).token;
      await betreuerUebergeben(pool, { an: ids.weitere, akteur: 'konsole', bisherigerWirdRolle: 'weitere' });
      try {
        expect((await zugangsZustandLesen(pool, ids.haupt)).rolle).toBe('betreuer');
        const antwort = await einloesen(token);

        expect(antwort.statusCode).toBe(403);
        expect(antwort.body).toContain('darf sie nicht mehr ausstellen');
        expect(await kontoDa('neu-s@example.org')).toBe(false);
      } finally {
        await betreuungZuruecksetzen(pool, ids.haupt, ids.weitere);
      }
    });
  });

  describe('Rückfrage vor dem Sperren (COPI-280)', () => {
    const gesperrt = async () => (await pool.query('SELECT 1 FROM cockpit.betreuer_person WHERE gesperrt_am IS NOT NULL')).rowCount;
    const seiten = [
      ['haupt', SYSTEM],
      ['admin', BETRIEB],
    ] as const;

    it.each(seiten)('GET zeigt %s Name und Folge und sperrt nicht', async (wer, pfad) => {
      const antwort = await seite(wer, `${pfad}/personen/${ids.weitere}/sperren`);

      expect(antwort.statusCode).toBe(200);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body).toContain('weitere sperren?');
      expect(antwort.body).toContain('Die Person hat sofort keinen Zugang mehr. Die Sperre lässt sich nicht zurücknehmen.');
      expect(antwort.body).toContain('neue Einladung des Hauptbetreuers an eine andere E-Mail-Adresse');
      expect(antwort.body).toContain(`<form method="post" action="${pfad}/personen/${ids.weitere}/sperren"`);
      expect(antwort.body).toContain(`<a href="${pfad}" class="knopf knopf-sekundaer">Abbrechen</a>`);
      expect(await gesperrt()).toBe(0);
    });

    it('nimmt die Adresse einer gesperrten Person nicht mehr an (belegt den Satz der Rückfrage)', async () => {
      await senden('haupt', `${SYSTEM}/personen/${ids.weitere}/sperren`);

      const antwort = await senden('haupt', `${SYSTEM}/einladen`, { email: 'weitere@example.org' });

      expect(antwort.headers.location).toBe(`${SYSTEM}?einladung=vorhanden#einladen-titel`);
    });

    it('ohne Recht: neutrale 404', async () => {
      for (const wer of ['weitere', 'admin', 'mitarbeiter'] as const) {
        expect((await seite(wer, `${SYSTEM}/personen/${ids.weitere}/sperren`)).statusCode, wer).toBe(404);
      }
      for (const wer of ['haupt', 'weitere', 'mitarbeiter'] as const) {
        expect((await seite(wer, `${BETRIEB}/personen/${ids.weitere}/sperren`)).statusCode, wer).toBe(404);
      }
    });

    it.each(seiten)('führt %s ohne sperrbare Person zum vorhandenen Hinweis', async (wer, pfad) => {
      expect((await seite(wer, `${pfad}/personen/${ids.haupt}/sperren`)).headers.location).toBe(`${pfad}?person=unbekannt#personen-titel`);
      expect((await seite(wer, `${pfad}/personen/gibtsnicht/sperren`)).headers.location).toBe(`${pfad}?person=unbekannt#personen-titel`);
      await senden(wer, `${pfad}/personen/${ids.weitere}/sperren`);
      expect((await seite(wer, `${pfad}/personen/${ids.weitere}/sperren`)).headers.location).toBe(`${pfad}?person=schon-gesperrt#personen-titel`);
      expect((await senden(wer, `${pfad}/personen/${ids.weitere}/sperren`)).headers.location).toBe(`${pfad}?person=schon-gesperrt#personen-titel`);
    });
  });

  describe('Sperren unter Betrieb und Daten', () => {
    it('zeigt dem Betriebs-Admin die Personen und den Knopf nur für weitere, nicht gesperrte Personen', async () => {
      const antwort = await seite('admin', BETRIEB);

      expect(antwort.statusCode).toBe(200);
      expect(antwort.body).toContain('haupt@example.org');
      expect(antwort.body).toContain(`href="${BETRIEB}/personen/${ids.weitere}/sperren"`);
      expect(antwort.body).not.toContain(`action="${BETRIEB}/personen/`);
      expect(antwort.body).not.toContain(`/personen/${ids.haupt}/sperren`);
    });

    it('sperrt eine weitere Person, 303 mit Hinweis; deren nächste Anfrage hat keinen Zugang', async () => {
      const antwort = await senden('admin', `${BETRIEB}/personen/${ids.weitere}/sperren`);

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(`${BETRIEB}?person=gesperrt#personen-titel`);
      expect((await seite('weitere', SYSTEM)).statusCode).not.toBe(200);
      const hinweis = await seite('admin', antwort.headers.location?.toString().split('#')[0] ?? '');
      expect(hinweis.body).toContain('Die Person ist gesperrt');
      expect(hinweis.body).toContain('gesperrt</span>');
      expect(hinweis.body).not.toContain('/sperren"');
    });

    it('sperrt nie den Hauptbetreuer', async () => {
      const antwort = await senden('admin', `${BETRIEB}/personen/${ids.haupt}/sperren`);

      expect(antwort.headers.location).toBe(`${BETRIEB}?person=unbekannt#personen-titel`);
      expect((await seite('haupt', SYSTEM)).statusCode).toBe(200);
    });

    it('lässt auf der Betreiber-Instanz den Hauptbetreuer sperren, nie sich selbst; die weitere Person hat dort kein Admin-Recht (M5)', async () => {
      const selbst = await senden('haupt', `${BETRIEB}/personen/${ids.haupt}/sperren`, {}, HERKUNFT, appBetreiber);
      const weitere = await senden('weitere', `${BETRIEB}/personen/${ids.haupt}/sperren`, {}, HERKUNFT, appBetreiber);

      expect(selbst.headers.location).toBe(`${BETRIEB}?person=unbekannt#personen-titel`);
      expect(weitere.statusCode).toBe(404);
      expect((await zugangsZustandLesen(pool, ids.weitere)).rolle).toBe('betreuer');
    });

    it('gibt auf der Betreiber-Instanz nur dem Hauptbetreuer die Rechte des Betriebs-Admins (F2, M5)', async () => {
      for (const pfad of ['/benutzer', '/verwaltung/system/rollen', BETRIEB]) {
        expect((await seite('haupt', pfad, appBetreiber)).statusCode, `haupt ${pfad}`).toBe(200);
        expect((await seite('weitere', pfad, appBetreiber)).statusCode, `weitere ${pfad}`).toBe(404);
      }
      expect((await seite('weitere', SYSTEM, appBetreiber)).statusCode).toBe(200);
    });

    it.each(['haupt', 'weitere', 'mitarbeiter'] as const)('antwortet %s auf einer Kunden-Instanz ohne das Recht mit der neutralen 404', async (wer) => {
      expect((await senden(wer, `${BETRIEB}/personen/${ids.weitere}/sperren`)).statusCode).toBe(404);
      expect((await zugangsZustandLesen(pool, ids.weitere)).rolle).toBe('betreuer');
    });

    it('weist eine fremde Herkunft ab', async () => {
      const antwort = await senden('admin', `${BETRIEB}/personen/${ids.weitere}/sperren`, {}, { host: 'localhost:3000', origin: 'http://boese.example' });

      expect(antwort.statusCode).toBe(403);
      expect((await zugangsZustandLesen(pool, ids.weitere)).rolle).toBe('betreuer');
    });
  });
});
