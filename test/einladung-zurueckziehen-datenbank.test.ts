/**
 * Offene Einladungen zurückziehen (COPI-279, K4), im Speicher und über die drei Seiten mit echten Sitzungen gegen die echte
 * Datenbank.
 *
 * Sicherheitskritisch: Nach dem Zurückziehen ist der Link tot wie ein unbekannter und legt kein Konto an; zurückziehen darf
 * nur, wer die Einladung auch aussprechen darf, und eine fremde Einladung sieht aus wie eine unbekannte Nummer.
 *
 * Läuft nur mit `TEST_DATABASE_URL` und räumt dort `cockpit."user"` und `cockpit.einladung` ab. Niemals gegen eine
 * Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { vertretungErteilen } from '../src/auth/admin-vertretung.js';
import { einladungAnlegen, einladungZurueckziehen, type EinladungsRolle } from '../src/auth/einladung-speicher.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { zustellungenAbwarten } from '../src/ereignisse/melden.js';
import type { Mailversand } from '../src/mail/versand.js';
import { buildApp } from '../src/server/app.js';
import { chatLeeren, ereignisseAbraeumen, FORMULAR_KOPF, formular, kontenLoeschen, kontoEinrichten, protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const HERKUNFT = { host: 'localhost:3000', origin: BASIS_URL };
const BENUTZER = '/benutzer';
const ADMINS = '/verwaltung/system/betriebs-admins';
const BETREUUNG = '/verwaltung/system/betreuung';
const ZURUECKGEZOGEN = 'Die Einladung ist zurückgezogen.';
const NICHT_OFFEN = 'Diese Einladung ist nicht mehr offen.';
const ALLE: readonly EinladungsRolle[] = ['betriebs_admin', 'betrieb_mitarbeiter', 'betreuer'];
const ANKER = 'einladungen-titel';

type Wer = 'haupt' | 'weitere' | 'admin' | 'mitarbeiter';
type Instanz = 'kunde' | 'betreiber';

const ADRESSEN: Readonly<Record<EinladungsRolle, string>> = {
  betriebs_admin: 'neu-admin@example.org',
  betrieb_mitarbeiter: 'neu-mitarbeit@example.org',
  betreuer: 'neu-betreuung@example.org',
};

describe.skipIf(!testDatenbankUrl)('Einladungen zurückziehen (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  const apps = {} as Record<Instanz, FastifyInstance>;
  const cookies: Record<Wer, string> = { haupt: '', weitere: '', admin: '', mitarbeiter: '' };
  const ids: Record<Wer, string> = { haupt: '', weitere: '', admin: '', mitarbeiter: '' };
  const versand: Mailversand = { senden: () => Promise.resolve() };

  async function einladung(rolle: EinladungsRolle, email = ADRESSEN[rolle]): Promise<{ id: number; token: string }> {
    const { token } = await einladungAnlegen(pool, email, ids.haupt, rolle);
    const zeile = await pool.query<{ id: string }>('SELECT id::text AS id FROM cockpit.einladung WHERE email = $1 AND verbraucht_am IS NULL', [email]);
    return { id: Number(zeile.rows[0]?.id), token };
  }

  const offen = async (): Promise<string[]> =>
    (await pool.query<{ email: string }>('SELECT email FROM cockpit.einladung WHERE verbraucht_am IS NULL ORDER BY email')).rows.map((zeile) => zeile.email);

  const kontoZu = async (email: string): Promise<number> => (await pool.query('SELECT 1 FROM cockpit."user" WHERE email = $1', [email])).rowCount ?? 0;

  const seite = (wer: Wer, url: string, instanz: Instanz = 'kunde') => apps[instanz].inject({ method: 'GET', url, headers: { cookie: cookies[wer] } });

  const zurueckziehen = (wer: Wer, pfad: string, nummer: number | string, instanz: Instanz = 'kunde', kopf: Record<string, string> = HERKUNFT) =>
    apps[instanz].inject({ method: 'POST', url: `${pfad}/einladungen/${String(nummer)}/zurueckziehen`, headers: { ...FORMULAR_KOPF, cookie: cookies[wer], ...kopf }, payload: '' });

  const ziel = (pfad: string, ergebnis: 'zurueckgezogen' | 'nicht-offen') => `${pfad}?zurueckziehen=${ergebnis}#${ANKER}`;

  const linkLaden = (token: string) => apps.kunde.inject({ method: 'GET', url: `/einladung/${token}` });

  async function annehmen(token: string) {
    const antwort = await apps.kunde.inject({
      method: 'POST',
      url: `/einladung/${token}`,
      headers: { ...FORMULAR_KOPF, ...HERKUNFT },
      payload: formular({ name: 'Neue Person', passwort: PASSWORT, passwortWiederholung: PASSWORT }),
    });
    await zustellungenAbwarten();
    return antwort;
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await chatLeeren(pool);
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    apps.kunde = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, versand });
    apps.betreiber = buildApp({ nodeEnv: 'test', betreiberInstanz: true }, { auth, pool, basisUrl: BASIS_URL, versand });
    const einrichtung = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    await apps.kunde.ready();
    const rollen: Record<Wer, string> = { haupt: 'betreuer', weitere: 'betreuer', admin: 'betriebs_admin', mitarbeiter: 'betrieb_mitarbeiter' };
    const arten: Partial<Record<Wer, string>> = { haupt: 'haupt', weitere: 'weitere' };
    for (const wer of Object.keys(cookies) as Wer[]) {
      const konto = await kontoEinrichten(einrichtung, auth, { email: `${wer}@example.org`, passwort: PASSWORT, name: wer, mitZweitemFaktor: true });
      cookies[wer] = konto.cookie;
      ids[wer] = konto.id;
      await pool.query('UPDATE cockpit."user" SET rolle = $2, betreuer_art = $3 WHERE id = $1', [konto.id, rollen[wer], arten[wer] ?? null]);
    }
    await pool.query('INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von) VALUES ($1, $2)', [ids.weitere, ids.haupt]);
    await einrichtung.close();
  }, 90_000);

  beforeEach(async () => {
    await ereignisseAbraeumen(pool);
    await chatLeeren(pool);
    await pool.query('DELETE FROM cockpit.einladung');
    await pool.query(`DELETE FROM cockpit.account WHERE "userId" IN (SELECT id FROM cockpit."user" WHERE email LIKE 'neu-%')`);
    await pool.query(`DELETE FROM cockpit.session WHERE "userId" IN (SELECT id FROM cockpit."user" WHERE email LIKE 'neu-%')`);
    await pool.query(`DELETE FROM cockpit."user" WHERE email LIKE 'neu-%'`);
    await pool.query('UPDATE cockpit.session SET "createdAt" = now()');
  });

  afterAll(async () => {
    await Promise.all([apps.kunde.close(), apps.betreiber.close()]);
    await chatLeeren(pool);
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    await pool.end();
  });

  describe('im Speicher', () => {
    it('entwertet die Einladung und protokolliert sie mit Nummer und Rolle, ein zweites Mal nichts', async () => {
      const { id } = await einladung('betriebs_admin');
      const marke = await protokollMarke(pool);

      expect(await einladungZurueckziehen(pool, id, ids.admin, ALLE)).toBe('zurueckgezogen');
      expect(await einladungZurueckziehen(pool, id, ids.admin, ALLE)).toBe('nicht-offen');

      expect(await offen()).toEqual([]);
      expect(await protokollSeit(pool, marke)).toEqual([
        { art: 'einladung_zurueckgezogen', akteur: ids.admin, ziel: null, einzelheiten: { einladung_id: id, rolle: 'betriebs_admin' } },
      ]);
    });

    it('rührt eine Einladung außerhalb der Rollen und eine abgelaufene nicht an', async () => {
      const fremd = await einladung('betreuer');
      const alt = await einladung('betrieb_mitarbeiter');
      await pool.query(`UPDATE cockpit.einladung SET ablauf_am = now() - interval '1 second' WHERE id = $1`, [alt.id]);
      const marke = await protokollMarke(pool);

      expect(await einladungZurueckziehen(pool, fremd.id, ids.admin, ['betriebs_admin', 'betrieb_mitarbeiter'])).toBe('nicht-offen');
      expect(await einladungZurueckziehen(pool, alt.id, ids.admin, ALLE)).toBe('nicht-offen');
      expect(await einladungZurueckziehen(pool, fremd.id, ids.admin, [])).toBe('nicht-offen');

      expect(await offen()).toHaveLength(2);
      expect(await protokollSeit(pool, marke)).toEqual([]);
    });
  });

  it('macht den Link tot wie einen unbekannten und gibt die Adresse für eine neue Einladung frei', async () => {
    const { id, token } = await einladung('betrieb_mitarbeiter');
    expect((await linkLaden(token)).statusCode).toBe(200);

    const antwort = await zurueckziehen('admin', BENUTZER, id);

    expect(antwort.statusCode).toBe(303);
    expect(antwort.headers.location).toBe(ziel(BENUTZER, 'zurueckgezogen'));
    expect(antwort.headers['cache-control']).toBe('no-store');
    const tot = await linkLaden(token);
    const unbekannt = await linkLaden('A'.repeat(token.length));
    expect([tot.statusCode, tot.body]).toEqual([unbekannt.statusCode, unbekannt.body]);
    expect((await annehmen(token)).statusCode).toBe(404);
    expect(await kontoZu(ADRESSEN.betrieb_mitarbeiter)).toBe(0);

    const neu = await einladung('betrieb_mitarbeiter');
    expect((await linkLaden(neu.token)).statusCode).toBe(200);
  });

  it.each([
    ['Betriebs-Admin unter Benutzer', 'admin', BENUTZER, 'betrieb_mitarbeiter', 'kunde'],
    ['Betriebs-Admin unter Benutzer', 'admin', BENUTZER, 'betriebs_admin', 'kunde'],
    ['Betreuung eines Kunden unter Betriebs-Admins', 'haupt', ADMINS, 'betriebs_admin', 'kunde'],
    ['weitere Betreuer-Person unter Betriebs-Admins', 'weitere', ADMINS, 'betriebs_admin', 'kunde'],
    ['Hauptbetreuer in der Betreuung', 'haupt', BETREUUNG, 'betreuer', 'kunde'],
    ['Hauptbetreuer der Betreiber-Instanz unter Benutzer', 'haupt', BENUTZER, 'betrieb_mitarbeiter', 'betreiber'],
  ] as const)('lässt %s zurückziehen (%s, %s, %s)', async (_name, wer, pfad, rolle, instanz) => {
    const { id } = await einladung(rolle);

    const antwort = await zurueckziehen(wer, pfad, id, instanz);

    expect([antwort.statusCode, antwort.headers.location]).toEqual([303, ziel(pfad, 'zurueckgezogen')]);
    expect(await offen()).toEqual([]);
    expect((await seite(wer, `${pfad}?zurueckziehen=zurueckgezogen`, instanz)).body).toContain(ZURUECKGEZOGEN);
  });

  it.each([
    ['ein Betriebs-Admin an einer Einladung in die Betreuung', 'admin', BENUTZER, 'betreuer'],
    ['die Betriebs-Admins-Seite an einer Mitarbeiter-Einladung', 'haupt', ADMINS, 'betrieb_mitarbeiter'],
    ['die Betriebs-Admins-Seite an einer Einladung in die Betreuung', 'haupt', ADMINS, 'betreuer'],
    ['die Betreuung an einer Mitarbeiter-Einladung', 'haupt', BETREUUNG, 'betrieb_mitarbeiter'],
    ['die Betreuung an einer Betriebs-Admin-Einladung', 'haupt', BETREUUNG, 'betriebs_admin'],
  ] as const)('antwortet für %s wie bei einer unbekannten Nummer', async (_name, wer, pfad, rolle) => {
    const { id } = await einladung(rolle);

    const antwort = await zurueckziehen(wer, pfad, id);
    const unbekannt = await zurueckziehen(wer, pfad, 999_999_999);

    expect([antwort.statusCode, antwort.headers.location, antwort.body]).toEqual([unbekannt.statusCode, unbekannt.headers.location, unbekannt.body]);
    expect(antwort.headers.location).toBe(ziel(pfad, 'nicht-offen'));
    expect(await offen()).toEqual([ADRESSEN[rolle]]);
    expect((await seite(wer, `${pfad}?zurueckziehen=nicht-offen`)).body).toContain(NICHT_OFFEN);
  });

  it.each([
    ['einen Mitarbeiter unter Benutzer', 'mitarbeiter', BENUTZER, 'betrieb_mitarbeiter'],
    ['einen Mitarbeiter unter Betriebs-Admins', 'mitarbeiter', ADMINS, 'betriebs_admin'],
    ['einen Mitarbeiter in der Betreuung', 'mitarbeiter', BETREUUNG, 'betreuer'],
    ['die Betreuung eines Kunden unter Benutzer', 'haupt', BENUTZER, 'betrieb_mitarbeiter'],
    ['einen Betriebs-Admin unter Betriebs-Admins', 'admin', ADMINS, 'betriebs_admin'],
    ['einen Betriebs-Admin in der Betreuung', 'admin', BETREUUNG, 'betreuer'],
    ['eine weitere Betreuer-Person in der Betreuung', 'weitere', BETREUUNG, 'betreuer'],
  ] as const)('zeigt %s die neutrale 404 und ändert nichts', async (_name, wer, pfad, rolle) => {
    const { id } = await einladung(rolle);

    const antwort = await zurueckziehen(wer, pfad, id);

    expect(antwort.statusCode).toBe(404);
    expect(await offen()).toEqual([ADRESSEN[rolle]]);
  });

  it('lässt die Vertretung nur Mitarbeiter-Einladungen zurückziehen', async () => {
    expect(await vertretungErteilen(pool, { an: ids.weitere, von: ids.admin, bis: new Date(Date.now() + 60 * 60 * 1000) }, new Date())).toBe('erteilt');
    try {
      const admin = await einladung('betriebs_admin');
      const mitarbeit = await einladung('betrieb_mitarbeiter');

      expect((await zurueckziehen('weitere', BENUTZER, admin.id)).headers.location).toBe(ziel(BENUTZER, 'nicht-offen'));
      expect((await zurueckziehen('weitere', BENUTZER, mitarbeit.id)).headers.location).toBe(ziel(BENUTZER, 'zurueckgezogen'));
      expect(await offen()).toEqual([ADRESSEN.betriebs_admin]);
    } finally {
      await pool.query('DELETE FROM cockpit.admin_vertretung');
    }
  });

  it.each(['abc', '0', '-1', '1.5', '01', '1e3', '99999999999999999999'])('behandelt die Nummer %s wie eine unbekannte', async (nummer) => {
    await einladung('betrieb_mitarbeiter');

    const antwort = await zurueckziehen('admin', BENUTZER, nummer);

    expect([antwort.statusCode, antwort.headers.location]).toEqual([303, ziel(BENUTZER, 'nicht-offen')]);
    expect(await offen()).toHaveLength(1);
  });

  it.each([
    ['admin', BENUTZER, 'betrieb_mitarbeiter'],
    ['haupt', ADMINS, 'betriebs_admin'],
    ['haupt', BETREUUNG, 'betreuer'],
  ] as const)('weist eine fremde oder fehlende Herkunft ab (%s, %s)', async (wer, pfad, rolle) => {
    const { id } = await einladung(rolle);

    const fremd = await zurueckziehen(wer, pfad, id, 'kunde', { host: 'localhost:3000', origin: 'https://nachbar.example.com' });
    const ohne = await zurueckziehen(wer, pfad, id, 'kunde', { host: 'localhost:3000' });

    expect([fremd.statusCode, ohne.statusCode]).toEqual([403, 403]);
    expect(await offen()).toEqual([ADRESSEN[rolle]]);
  });

  describe('die Seiten', () => {
    const knoepfe = (html: string): string[] => [...html.matchAll(/aria-label="Zurückziehen: Einladung an ([^"]+)"/g)].map((treffer) => treffer[1] ?? '').sort();

    async function alleEinladen(): Promise<Record<EinladungsRolle, number>> {
      const nummern = {} as Record<EinladungsRolle, number>;
      for (const rolle of ALLE) {
        nummern[rolle] = (await einladung(rolle)).id;
      }
      return nummern;
    }

    it('zeigt unter Benutzer alle Einladungen, den Knopf aber nicht an der in die Betreuung', async () => {
      const nummern = await alleEinladen();

      const { body } = await seite('admin', BENUTZER);

      expect(body).toContain(ADRESSEN.betreuer);
      expect(knoepfe(body)).toEqual([ADRESSEN.betriebs_admin, ADRESSEN.betrieb_mitarbeiter]);
      expect(body).toContain(`action="${BENUTZER}/einladungen/${String(nummern.betriebs_admin)}/zurueckziehen"`);
      expect(body).not.toContain(ZURUECKGEZOGEN);
    });

    it.each([
      ['unter Betriebs-Admins', 'haupt', ADMINS, 'betriebs_admin'],
      ['in der Betreuung', 'haupt', BETREUUNG, 'betreuer'],
    ] as const)('zeigt %s nur die eigenen Einladungen mit Knopf', async (_name, wer, pfad, rolle) => {
      const nummern = await alleEinladen();

      const { body } = await seite(wer, pfad);

      expect(knoepfe(body)).toEqual([ADRESSEN[rolle]]);
      expect(body).toContain(`action="${pfad}/einladungen/${String(nummern[rolle])}/zurueckziehen"`);
      for (const andere of ALLE.filter((r) => r !== rolle)) {
        expect(body).not.toContain(ADRESSEN[andere]);
      }
    });

    it('zeigt einer weiteren Betreuer-Person die Einladungen in die Betreuung ohne Knopf', async () => {
      await einladung('betreuer');

      const { body } = await seite('weitere', BETREUUNG);

      expect(body).toContain(ADRESSEN.betreuer);
      expect(knoepfe(body)).toEqual([]);
    });

    it('zeigt zu einem unbekannten Schlüssel keinen Hinweis', async () => {
      const { body } = await seite('admin', `${BENUTZER}?zurueckziehen=constructor`);

      expect(body).not.toContain(ZURUECKGEZOGEN);
      expect(body).not.toContain(NICHT_OFFEN);
    });
  });

  describe('Annehmen und Zurückziehen im selben Moment (Review Focus 3)', () => {
    const wartende = async (): Promise<number> =>
      (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0]?.n ?? 0;

    async function bisWartend(anzahl: number): Promise<void> {
      for (let versuch = 0; versuch < 500 && (await wartende()) < anzahl; versuch += 1) {
        await new Promise((weiter) => setTimeout(weiter, 10));
      }
      expect(await wartende()).toBe(anzahl);
    }

    /** Hält die Zeile fest, bis beide in dieser Reihenfolge an ihr warten. */
    async function nacheinander<A, B>(id: number, erster: () => Promise<A>, zweiter: () => Promise<B>): Promise<[A, B]> {
      const sperre = await pool.connect();
      try {
        await sperre.query('BEGIN');
        await sperre.query('SELECT 1 FROM cockpit.einladung WHERE id = $1 FOR UPDATE', [id]);
        const a = erster();
        await bisWartend(1);
        const b = zweiter();
        await bisWartend(2);
        await sperre.query('COMMIT');
        return await Promise.all([a, b]);
      } finally {
        sperre.release();
      }
    }

    it('legt kein Konto an, wenn das Zurückziehen zuerst kommt', async () => {
      const { id, token } = await einladung('betrieb_mitarbeiter');

      const [weg, angenommen] = await nacheinander(id, () => zurueckziehen('admin', BENUTZER, id), () => annehmen(token));

      expect(weg.headers.location).toBe(ziel(BENUTZER, 'zurueckgezogen'));
      expect(angenommen.statusCode).toBe(404);
      expect(await kontoZu(ADRESSEN.betrieb_mitarbeiter)).toBe(0);
    });

    it('meldet „nicht mehr offen“, wenn das Annehmen zuerst kommt', async () => {
      const { id, token } = await einladung('betrieb_mitarbeiter');
      const marke = await protokollMarke(pool);

      const [angenommen, weg] = await nacheinander(id, () => annehmen(token), () => zurueckziehen('admin', BENUTZER, id));

      expect(angenommen.statusCode).toBe(303);
      expect(weg.headers.location).toBe(ziel(BENUTZER, 'nicht-offen'));
      expect(await kontoZu(ADRESSEN.betrieb_mitarbeiter)).toBe(1);
      expect((await protokollSeit(pool, marke)).map((eintrag) => eintrag.art)).not.toContain('einladung_zurueckgezogen');
    });
  });
});
