/**
 * Admin-Vertretung auf Zeit (COPI-259, E5) gegen die echte Datenbank: Speicher (erteilen, beenden, Grenzen), die Zugang-Schicht
 * (Rechte nur für eine gültige Betreuer-Person, nie `betreuer_zugriff_freigeben`, Fachdaten bleiben zu), die Seite
 * `Verwaltung › Betrieb und Daten › Betreuung` und die Sicherheitsmails.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { VERTRETUNG_RECHTE, vertretungBeenden, vertretungErteilen, vertretungLesen } from '../src/auth/admin-vertretung.js';
import { betreuerUebergeben } from '../src/auth/betreuer.js';
import { betreuerSperren } from '../src/auth/betreuer-personen.js';
import { erlaubteAktionen } from '../src/auth/benutzer-bearbeiten.js';
import { einladbareRollen, hatRecht, rechteBerechnen, type Zugang } from '../src/auth/berechtigung.js';
import { zugangLesenMitEigenenRollen } from '../src/auth/eigene-rollen-speicher.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { modulZugriffErlaubt, type SichtbaresModul } from '../src/module/sichtbarkeit.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';
import { zustellungenAbwarten } from '../src/ereignisse/melden.js';
import { buildApp } from '../src/server/app.js';
import { cliAusfuehren } from '../src/cli/befehle.js';
import { betreuungZuruecksetzen, ereignisseAbraeumen, FORMULAR_KOPF, formular, kontenLoeschen, kontoEinrichten, protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const HERKUNFT = { host: 'localhost:3000', origin: BASIS_URL };
const BETRIEB = '/verwaltung/betrieb/betreuung';
const TAG = 24 * 60 * 60 * 1000;

type Wer = 'haupt' | 'weitere' | 'admin' | 'mitarbeiter';

describe.skipIf(!testDatenbankUrl)('Admin-Vertretung (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let einrichtung: FastifyInstance;
  const gesendet: Nachricht[] = [];
  const cookies: Record<Wer, string> = { haupt: '', weitere: '', admin: '', mitarbeiter: '' };
  const ids: Record<Wer, string> = { haupt: '', weitere: '', admin: '', mitarbeiter: '' };

  /** Lässt die Mail mit dem Wiederherstellungslink scheitern (Review M2). */
  let linkMailScheitert = false;
  const versand: Mailversand = {
    senden: (nachricht) => {
      if (linkMailScheitert && nachricht.betreff === 'Zugang zu Ihrem Konto wiederherstellen') {
        return Promise.reject(new Error('smtp aus'));
      }
      gesendet.push(nachricht);
      return Promise.resolve();
    },
  };

  const jetzt = (): Date => new Date();
  const inTagen = (tage: number): Date => new Date(Date.now() + tage * TAG);

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, versand });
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
    await pool.query('DELETE FROM cockpit.admin_vertretung');
    await pool.query('DELETE FROM cockpit.betreuer_person');
    await pool.query(`INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von) VALUES ($1, $2)`, [ids.weitere, ids.haupt]);
  });

  afterAll(async () => {
    await Promise.all([app.close(), einrichtung.close()]);
    await kontenLoeschen(pool);
    await pool.end();
  });

  const seite = (wer: Wer, url: string) => app.inject({ method: 'GET', url, headers: { cookie: cookies[wer] } });
  const senden = (wer: Wer, url: string, felder: Record<string, string> = {}, kopf: Record<string, string> = HERKUNFT) =>
    app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf, cookie: cookies[wer] }, payload: formular(felder) }).then(async (antwort) => {
      await zustellungenAbwarten();
      return antwort;
    });

  const erteilen = (an: Wer, bis: Date, von: Wer = 'admin', zeitpunkt: Date = jetzt()) => vertretungErteilen(pool, { an: ids[an], bis, von: ids[von] }, zeitpunkt);

  async function vertretungsId(): Promise<number> {
    const zeile = await pool.query<{ id: string }>('SELECT id FROM cockpit.admin_vertretung WHERE beendet_am IS NULL ORDER BY id DESC LIMIT 1');
    return Number(zeile.rows[0]?.id);
  }

  /** Der Zugang einer Person, wie ihn die Schicht aus dem Basis-Zugang des Zugangslesers baut. */
  async function zugangVon(wer: Wer, zeitpunkt: Date = jetzt()): Promise<Zugang> {
    const rolle = wer === 'admin' ? 'betriebs_admin' : 'betreuer';
    const basis = (): Promise<Zugang> =>
      Promise.resolve({
        angemeldet: true,
        rolle,
        betreuerArt: wer === 'haupt' ? 'haupt' : 'weitere',
        zweiterFaktorAktiv: true,
        benutzerId: ids[wer],
        rechte: rechteBerechnen({ rolle, zweiterFaktorAktiv: true, betreiberInstanz: false }),
        betreiberInstanz: false,
      });
    return zugangLesenMitEigenenRollen(basis, pool, () => zeitpunkt)({} as FastifyRequest);
  }

  describe('Speicher', () => {
    it('erteilt einer gültigen Betreuer-Person eine Vertretung und protokolliert sie mit dem Ende als Zahl', async () => {
      const marke = await protokollMarke(pool);
      const bis = inTagen(10);

      expect(await erteilen('weitere', bis)).toBe('erteilt');

      expect((await vertretungLesen(pool, ids.weitere, jetzt()))?.bis.getTime()).toBe(bis.getTime());
      expect(await protokollSeit(pool, marke)).toEqual([
        { art: 'admin_vertretung_erteilt', akteur: ids.admin, ziel: ids.weitere, einzelheiten: { bis: Math.floor(bis.getTime() / 1000) } },
      ]);
    });

    it('lehnt 31 Tage ab und legt nichts an', async () => {
      const marke = await protokollMarke(pool);

      expect(await erteilen('weitere', inTagen(31))).toBe('zu-lang');

      expect((await pool.query('SELECT 1 FROM cockpit.admin_vertretung')).rowCount).toBe(0);
      expect(await protokollSeit(pool, marke)).toEqual([]);
    });

    it('nimmt 30 Tage an', async () => {
      expect(await erteilen('weitere', inTagen(30))).toBe('erteilt');
    });

    it('lehnt ein Ende in der Vergangenheit ab', async () => {
      expect(await erteilen('weitere', inTagen(-1))).toBe('vergangen');
    });

    it('hält die Grenze auch in der Datenbank (CHECK)', async () => {
      await expect(
        pool.query(`INSERT INTO cockpit.admin_vertretung (an, erteilt_von, bis) VALUES ($1, $2, now() + interval '31 days')`, [ids.weitere, ids.admin]),
      ).rejects.toThrow(/admin_vertretung_hoechstens_30_tage/);
    });

    it.each([
      ['ein Betriebs-Admin', 'admin'],
      ['ein Mitarbeiter', 'mitarbeiter'],
    ] as const)('erteilt nur an eine Betreuer-Person, nicht an %s', async (_text, wer) => {
      expect(await erteilen(wer, inTagen(5))).toBe('kein-betreuer');
      expect((await pool.query('SELECT 1 FROM cockpit.admin_vertretung')).rowCount).toBe(0);
    });

    it('erteilt nicht an ein unbekanntes Konto und nicht an sich selbst', async () => {
      expect(await vertretungErteilen(pool, { an: 'gibt-es-nicht', bis: inTagen(5), von: ids.admin }, jetzt())).toBe('kein-betreuer');
      expect(await vertretungErteilen(pool, { an: ids.haupt, bis: inTagen(5), von: ids.haupt }, jetzt())).toBe('kein-betreuer');
    });

    it.each([
      ['gesperrten', `gesperrt_am = now(), gesperrt_von = '__ADMIN__'`],
      ['abgelaufenen', `gueltig_bis = now() - interval '1 minute'`],
    ])('erteilt nicht an einen %s weiteren Betreuer', async (_text, satz) => {
      await pool.query(`UPDATE cockpit.betreuer_person SET ${satz.replace('__ADMIN__', ids.admin)} WHERE benutzer_id = $1`, [ids.weitere]);

      expect(await erteilen('weitere', inTagen(5))).toBe('kein-betreuer');
    });

    it('erteilt höchstens eine aktive Vertretung je Person', async () => {
      expect(await erteilen('weitere', inTagen(5))).toBe('erteilt');

      expect(await erteilen('weitere', inTagen(8))).toBe('schon-aktiv');
      expect((await pool.query('SELECT 1 FROM cockpit.admin_vertretung')).rowCount).toBe(1);
    });

    it('erteilt wieder, wenn die erste beendet oder abgelaufen ist', async () => {
      await erteilen('weitere', inTagen(5));
      expect(await vertretungBeenden(pool, { id: await vertretungsId(), von: ids.admin })).toBe(true);
      expect(await erteilen('weitere', inTagen(5))).toBe('erteilt');

      // Sechs Tage später ist die erste abgelaufen.
      expect(await erteilen('weitere', inTagen(11), 'admin', inTagen(6))).toBe('erteilt');
    });

    it('beendet einmal, mit Protokoll', async () => {
      await erteilen('weitere', inTagen(5));
      const id = await vertretungsId();
      const marke = await protokollMarke(pool);

      expect(await vertretungBeenden(pool, { id, von: ids.admin })).toBe(true);
      expect(await vertretungBeenden(pool, { id, von: ids.admin })).toBe(false);

      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'admin_vertretung_beendet', akteur: ids.admin, ziel: ids.weitere, einzelheiten: {} }]);
      expect(await vertretungLesen(pool, ids.weitere, jetzt())).toBeUndefined();
    });

    it('beendet eine Nummer nicht, die es nicht gibt', async () => {
      expect(await vertretungBeenden(pool, { id: 999_999, von: ids.admin })).toBe(false);
    });

    it('sperrt die Endfelder nach dem Setzen und alle anderen Spalten immer', async () => {
      await erteilen('weitere', inTagen(5));
      await vertretungBeenden(pool, { id: await vertretungsId(), von: ids.admin });

      await expect(pool.query(`UPDATE cockpit.admin_vertretung SET beendet_am = now() + interval '1 day'`)).rejects.toThrow(/admin_vertretung_nur_beenden/);
      await expect(pool.query(`UPDATE cockpit.admin_vertretung SET beendet_am = NULL, beendet_von = NULL`)).rejects.toThrow(/admin_vertretung_nur_beenden/);
      await expect(pool.query(`UPDATE cockpit.admin_vertretung SET bis = bis + interval '1 day'`)).rejects.toThrow(/admin_vertretung_nur_beenden/);
      await expect(pool.query(`UPDATE cockpit.admin_vertretung SET an = $1`, [ids.haupt])).rejects.toThrow(/admin_vertretung_nur_beenden/);
    });
  });

  describe('Zugang (Review Focus 2)', () => {
    it('gibt einer Betreuer-Person mit Vertretung benutzer_sehen, aber nicht betreuer_zugriff_freigeben', async () => {
      const ohne = await zugangVon('weitere');
      expect(hatRecht(ohne, 'benutzer_sehen')).toBe(false);
      const bis = inTagen(5);
      await erteilen('weitere', bis);

      const mit = await zugangVon('weitere');

      expect(hatRecht(mit, 'benutzer_sehen')).toBe(true);
      expect(hatRecht(mit, 'benutzer_bearbeiten')).toBe(true);
      expect(hatRecht(mit, 'chat_nutzen')).toBe(true);
      expect(hatRecht(mit, 'betreuer_zugriff_freigeben')).toBe(false);
      expect(VERTRETUNG_RECHTE.every((recht) => hatRecht(mit, recht))).toBe(true);
      expect(mit.vertretungBis?.getTime()).toBe(bis.getTime());
    });

    it('gibt einer abgelaufenen Vertretung nichts', async () => {
      await erteilen('weitere', inTagen(5));

      const zugang = await zugangVon('weitere', inTagen(5.5));

      expect(hatRecht(zugang, 'benutzer_sehen')).toBe(false);
      expect(zugang.vertretungBis).toBeUndefined();
    });

    it('gibt einer beendeten Vertretung nichts', async () => {
      await erteilen('weitere', inTagen(5));
      await vertretungBeenden(pool, { id: await vertretungsId(), von: ids.admin });

      expect(hatRecht(await zugangVon('weitere'), 'benutzer_sehen')).toBe(false);
    });

    it('gibt der Vertretung einer anderen Person nichts', async () => {
      await erteilen('weitere', inTagen(5));

      expect(hatRecht(await zugangVon('haupt'), 'benutzer_sehen')).toBe(false);
    });

    it('lässt einen Betriebs-Admin unverändert', async () => {
      await erteilen('weitere', inTagen(5));

      const zugang = await zugangVon('admin');

      expect(zugang.vertretungBis).toBeUndefined();
      expect(hatRecht(zugang, 'betreuer_zugriff_freigeben')).toBe(true);
    });

    it('lässt ein Fachmodul ohne Freigabe auch mit Vertretung zu', async () => {
      await erteilen('weitere', inTagen(5));
      const fachmodul = { kennung: 'fach', block: { art: 'fach', rollen: ['betriebs_admin'] }, betreuerZugriff: 'aus' } as unknown as SichtbaresModul;

      const zugang = await zugangVon('weitere');

      expect(zugang.rolle).toBe('betreuer');
      expect(zugang.eigeneModule).toBeUndefined();
      expect(modulZugriffErlaubt(zugang, fachmodul)).toBe(false);
    });

    it('liest je Anfrage einmal: Vertretung und Registry (Modulrechte, COPI-260) je eine Abfrage', async () => {
      await erteilen('weitere', inTagen(5));
      const anfrage = {} as FastifyRequest;
      const abfragen: string[] = [];
      const gezaehlt = { query: (...argumente: unknown[]) => (abfragen.push(String(argumente[0])), (pool.query as (...a: unknown[]) => unknown)(...argumente)) } as unknown as pg.Pool;
      const basis = (): Promise<Zugang> =>
        Promise.resolve({ angemeldet: true, rolle: 'betreuer', zweiterFaktorAktiv: true, benutzerId: ids.weitere, rechte: new Set(), betreiberInstanz: false });
      const lesen = zugangLesenMitEigenenRollen(basis, gezaehlt, jetzt);

      await lesen(anfrage);
      await lesen(anfrage);

      expect(abfragen).toHaveLength(2);
      expect(abfragen.filter((sql) => sql.includes('admin_vertretung'))).toHaveLength(1);
    });
  });

  describe('die Seite Betreuung', () => {
    const erteilenSeite = (wer: Wer, felder: Record<string, string>, kopf?: Record<string, string>) => senden(wer, `${BETRIEB}/vertretung/erteilen`, felder, kopf);
    const tag = (tage: number): string => new Date(Date.now() + tage * TAG).toISOString().slice(0, 10);

    it('zeigt dem Betriebs-Admin das Formular mit den Betreuer-Personen', async () => {
      const antwort = await seite('admin', BETRIEB);

      expect(antwort.statusCode).toBe(200);
      expect(antwort.body).toContain('Vertretung');
      expect(antwort.body).toContain('action="/verwaltung/betrieb/betreuung/vertretung/erteilen"');
      expect(antwort.body).toContain(ids.weitere);
    });

    it('erteilt, schreibt Protokoll und schickt beide Mails', async () => {
      const antwort = await erteilenSeite('admin', { an: ids.weitere, bis: tag(5) });

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toContain('vertretung=erteilt');
      expect(await vertretungLesen(pool, ids.weitere, jetzt())).toBeDefined();
      const empfaenger = gesendet.map((mail) => mail.an).sort();
      expect(empfaenger).toEqual(['admin@example.org', 'weitere@example.org']);
      expect(gesendet.every((mail) => mail.betreff === 'Vertretung des Betriebs-Admins erteilt')).toBe(true);
    });

    it('zeigt die aktive Vertretung mit Ende und bietet Beenden an, beenden schickt wieder beide Mails', async () => {
      await erteilenSeite('admin', { an: ids.weitere, bis: tag(5) });
      gesendet.length = 0;
      const id = await vertretungsId();

      expect((await seite('admin', BETRIEB)).body).toContain(`/vertretung/${String(id)}/beenden`);
      const antwort = await senden('admin', `${BETRIEB}/vertretung/${String(id)}/beenden`);

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toContain('vertretung=beendet');
      expect(await vertretungLesen(pool, ids.weitere, jetzt())).toBeUndefined();
      expect(gesendet.map((mail) => mail.an).sort()).toEqual(['admin@example.org', 'weitere@example.org']);
      expect(gesendet.every((mail) => mail.betreff === 'Vertretung des Betriebs-Admins beendet')).toBe(true);
    });

    it('lehnt 31 Tage mit Hinweis ab, ohne Zeile und Mail', async () => {
      const antwort = await erteilenSeite('admin', { an: ids.weitere, bis: tag(32) });

      expect(antwort.headers.location).toContain('vertretung=zu-lang');
      expect((await pool.query('SELECT 1 FROM cockpit.admin_vertretung')).rowCount).toBe(0);
      expect(gesendet).toEqual([]);
    });

    it.each([
      ['ohne Datum', { an: '', bis: '' }],
      ['mit unmöglichem Datum', { an: '', bis: '2026-02-31' }],
    ])('lehnt eine Eingabe %s ab', async (_text, felder) => {
      const antwort = await erteilenSeite('admin', { ...felder, an: ids.weitere });

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toContain('vertretung=eingabe');
      expect((await pool.query('SELECT 1 FROM cockpit.admin_vertretung')).rowCount).toBe(0);
    });

    it('verlangt die Herkunft', async () => {
      const antwort = await erteilenSeite('admin', { an: ids.weitere, bis: tag(5) }, { host: 'localhost:3000', origin: 'https://boese.example.org' });

      expect(antwort.statusCode).toBe(403);
      expect((await pool.query('SELECT 1 FROM cockpit.admin_vertretung')).rowCount).toBe(0);
    });

    it.each(['mitarbeiter', 'haupt', 'weitere'] as const)('lässt %s auf einem Kunden-System nicht erteilen (404)', async (wer) => {
      const antwort = await erteilenSeite(wer, { an: ids.weitere, bis: tag(5) });

      expect(antwort.statusCode).toBe(404);
      expect((await pool.query('SELECT 1 FROM cockpit.admin_vertretung')).rowCount).toBe(0);
    });

    it('lässt die vertretende Person weder die Seite noch Erteilen, Beenden oder Verlängern erreichen', async () => {
      await erteilen('weitere', inTagen(5));
      const id = await vertretungsId();

      expect((await seite('weitere', BETRIEB)).statusCode).toBe(404);
      expect((await erteilenSeite('weitere', { an: ids.weitere, bis: tag(20) })).statusCode).toBe(404);
      expect((await erteilenSeite('weitere', { an: ids.haupt, bis: tag(20) })).statusCode).toBe(404);
      expect((await senden('weitere', `${BETRIEB}/vertretung/${String(id)}/beenden`)).statusCode).toBe(404);
      expect(await vertretungsId()).toBe(id);
      expect((await pool.query('SELECT 1 FROM cockpit.admin_vertretung')).rowCount).toBe(1);
    });

    it('gibt der vertretenden Person die Benutzerverwaltung des Kunden und zeigt den Hinweis in der Kopfzeile', async () => {
      expect((await seite('weitere', '/benutzer')).statusCode).not.toBe(200);
      await erteilen('weitere', inTagen(5));

      const antwort = await seite('weitere', '/verwaltung');

      expect(antwort.statusCode).toBe(200);
      expect(antwort.body).toContain('Vertretung bis');
      expect((await seite('weitere', '/benutzer')).statusCode).toBe(200);
      expect((await seite('haupt', '/verwaltung')).body).not.toContain('Vertretung bis');
    });

    it('meldet beenden einer unbekannten Nummer mit Hinweis', async () => {
      const antwort = await senden('admin', `${BETRIEB}/vertretung/999999/beenden`);

      expect(antwort.headers.location).toContain('vertretung=unbekannt');
    });
  });
  describe('Reichweite bei Konten (wie der Betriebs-Admin)', () => {
    const ziel = (id: string, rolle: string) => ({ id, rolle });

    it('lässt die vertretende Person Mitarbeiter bearbeiten und einladen, nie Betriebs-Admins', async () => {
      await erteilen('weitere', inTagen(5));
      const zugang = await zugangVon('weitere');

      expect(erlaubteAktionen(zugang, ziel('m', 'betrieb_mitarbeiter'))).toEqual(expect.arrayContaining(['name', 'email', 'entfernen', 'zuruecksetzen']));
      expect(erlaubteAktionen(zugang, ziel(ids.admin, 'betriebs_admin'))).toEqual([]);
      expect(einladbareRollen(zugang)).toEqual(['betrieb_mitarbeiter']);
    });

    it('lässt den Betreuer eines Kunden ohne Vertretung weder Mitarbeiter bearbeiten noch Mitarbeiter einladen', async () => {
      const zugang = await zugangVon('weitere');

      expect(erlaubteAktionen(zugang, ziel('m', 'betrieb_mitarbeiter'))).toEqual([]);
      expect(einladbareRollen(zugang)).toEqual(['betriebs_admin']);
    });

    it('zeigt der vertretenden Person die Seite eines Mitarbeiters, nie die eines Betriebs-Admins (auch der Vertretenen)', async () => {
      await erteilen('weitere', inTagen(5));

      expect((await seite('weitere', `/benutzer/${ids.mitarbeiter}`)).statusCode).toBe(200);
      expect((await seite('weitere', `/benutzer/${ids.admin}`)).statusCode).toBe(404);
      const einladung = await seite('weitere', '/einladung');
      expect(einladung.statusCode).toBe(200);
      expect(einladung.body).toContain('value="betrieb_mitarbeiter"');
      expect(einladung.body).not.toContain('value="betriebs_admin"');
    });

    it('ohne Vertretung sieht der Betreuer eines Kunden keinen Mitarbeiter', async () => {
      expect((await seite('weitere', `/benutzer/${ids.mitarbeiter}`)).statusCode).toBe(404);
    });
  });

  describe('Sperre und Übergabe beenden die Vertretung', () => {
    async function laufende(): Promise<number> {
      return (await pool.query('SELECT 1 FROM cockpit.admin_vertretung WHERE beendet_am IS NULL')).rowCount ?? 0;
    }

    it('beendet beim Sperren, mit Protokoll, und lebt nie wieder auf', async () => {
      await erteilen('weitere', inTagen(5));
      const marke = await protokollMarke(pool);

      expect(await betreuerSperren(pool, { benutzerId: ids.weitere, von: ids.admin })).toBe('gesperrt');

      expect(await laufende()).toBe(0);
      expect((await protokollSeit(pool, marke)).map((eintrag) => eintrag.art)).toEqual(['betreuer_gesperrt', 'admin_vertretung_beendet']);
      expect(await vertretungLesen(pool, ids.weitere, jetzt())).toBeUndefined();
    });

    it('beendet bei der Übergabe die Vertretung des Ziels und des bisherigen Hauptbetreuers', async () => {
      await erteilen('weitere', inTagen(5));
      await erteilen('haupt', inTagen(5));
      const marke = await protokollMarke(pool);

      try {
        await betreuerUebergeben(pool, { an: ids.weitere, bisherigerWirdRolle: 'betriebs_admin', akteur: 'konsole' });

        expect(await laufende()).toBe(0);
        expect(await vertretungLesen(pool, ids.weitere, jetzt())).toBeUndefined();
        expect(await vertretungLesen(pool, ids.haupt, jetzt())).toBeUndefined();
        expect((await protokollSeit(pool, marke)).filter((eintrag) => eintrag.art === 'admin_vertretung_beendet').map((eintrag) => eintrag.ziel).sort()).toEqual([ids.haupt, ids.weitere].sort());
      } finally {
        await betreuungZuruecksetzen(pool, ids.haupt, ids.weitere);
      }
    });
  });
  describe('der Betriebs-Admin lädt Betriebs-Admins ein (Schlussreview I4)', () => {
    const NEU = 'zweiter-admin@example.org';
    const hinweise = (betreff: string): string[] => gesendet.filter((mail) => mail.betreff === betreff).map((mail) => mail.an).sort();

    beforeEach(async () => {
      await pool.query(`DELETE FROM cockpit.einladung WHERE email = $1`, [NEU]);
    });

    it('lädt ein, meldet es allen Betriebs-Admins ohne Adresse und Link, und meldet das Einlösen', async () => {
      const antwort = await senden('admin', '/einladung', { email: NEU, rolle: 'betriebs_admin' });

      expect(antwort.statusCode).toBe(200);
      expect(hinweise('Weiterer Betriebs-Admin eingeladen')).toEqual(['admin@example.org']);
      const hinweis = gesendet.find((mail) => mail.betreff === 'Weiterer Betriebs-Admin eingeladen');
      expect(`${hinweis?.text ?? ''}${hinweis?.html ?? ''}`).not.toMatch(/http|zweiter-admin/);
      const token = /\/einladung\/([A-Za-z0-9_-]+)/.exec(gesendet.find((mail) => mail.an === NEU)?.text ?? '')?.[1] ?? '';

      const einloesen = await app.inject({ method: 'POST', url: `/einladung/${token}`, headers: FORMULAR_KOPF, payload: formular({ name: 'Zweite Admin', passwort: PASSWORT, passwortWiederholung: PASSWORT }) });
      await zustellungenAbwarten();

      expect(einloesen.statusCode).toBe(303);
      expect((await pool.query(`SELECT rolle FROM cockpit."user" WHERE email = $1`, [NEU])).rows[0]?.rolle).toBe('betriebs_admin');
      expect(hinweise('Neuer Betriebs-Admin')).toContain('admin@example.org');
    });

    it('lässt die Vertretung und den Mitarbeiter keinen Betriebs-Admin einladen (neutrale 404, nichts angelegt)', async () => {
      await erteilen('weitere', inTagen(5));

      for (const wer of ['weitere', 'mitarbeiter'] as const) {
        expect((await senden(wer, '/einladung', { email: NEU, rolle: 'betriebs_admin' })).statusCode, wer).toBe(404);
      }
      expect((await pool.query(`SELECT 1 FROM cockpit.einladung WHERE email = $1`, [NEU])).rowCount).toBe(0);
      expect(hinweise('Weiterer Betriebs-Admin eingeladen')).toEqual([]);
    });
  });

  describe('ein vorzeitiges Ende durch Sperre oder Übergabe meldet sich wie ein Ende durch den Betriebs-Admin (Review M3)', () => {
    const BEENDET = 'Vertretung des Betriebs-Admins beendet';
    const beendetAn = (): string[] => gesendet.filter((mail) => mail.betreff === BEENDET).map((mail) => mail.an).sort();

    it('die Sperre unter Betrieb und Daten: Mail an die Person und alle Betriebs-Admins', async () => {
      await erteilen('weitere', inTagen(5));

      expect((await senden('admin', `${BETRIEB}/personen/${ids.weitere}/sperren`)).statusCode).toBe(303);

      expect(beendetAn()).toEqual(['admin@example.org', 'weitere@example.org']);
      expect(gesendet.find((mail) => mail.an === 'weitere@example.org')?.text).toContain('vorzeitig beendet');
    });

    it('die Übergabe am Server: Mail an die Person und alle Betriebs-Admins, mit SMTP aus der Umgebung', async () => {
      await erteilen('weitere', inTagen(5));
      const ausgabe: string[] = [];
      try {
        const code = await cliAusfuehren(['betreuer-uebergeben', '--an', 'weitere@example.org', '--bisheriger-wird', 'weitere'], {
          pool,
          basisUrl: BASIS_URL,
          ausgabe: (zeile) => ausgabe.push(zeile),
          fehlerausgabe: (zeile) => ausgabe.push(zeile),
          versand,
        });

        expect(code).toBe(0);
        expect(beendetAn()).toEqual(['admin@example.org', 'weitere@example.org']);
      } finally {
        await betreuungZuruecksetzen(pool, ids.haupt, ids.weitere);
      }
    });
  });

  describe('keine stille Hintertür (N1)', () => {
    const AKTION_BETREFF = 'Aktion der Vertretung des Betriebs-Admins';
    const aktionMails = (): Nachricht[] => gesendet.filter((mail) => mail.betreff === AKTION_BETREFF);

    beforeEach(async () => {
      await ereignisseAbraeumen(pool);
      await pool.query(`DELETE FROM cockpit."user" WHERE id = 'ziel-m'`);
      await pool.query(
        `INSERT INTO cockpit."user" (id, name, email, "emailVerified", "createdAt", "updatedAt", rolle, aktiviert_am)
         VALUES ('ziel-m', 'Mia Ziel', 'ziel-m@example.org', true, now(), now(), 'betrieb_mitarbeiter', now())`,
      );
      await pool.query(`INSERT INTO cockpit.account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt") VALUES ('ziel-m-konto', 'ziel-m', 'credential', 'ziel-m', 'altes-passwort', now(), now())`);
      await pool.query('UPDATE cockpit.session SET "createdAt" = now()');
    });

    async function bearbeiten(wer: Wer, felder: Record<string, string>) {
      const erster = await senden(wer, '/benutzer/ziel-m/aendern', felder);
      const bis = /name="bis" value="(\d+)"/.exec(erster.body)?.[1] ?? '';
      const token = /name="token" value="([A-Za-z0-9_-]{43})"/.exec(erster.body)?.[1] ?? '';
      return senden(wer, '/benutzer/ziel-m/bestaetigen', { ...felder, bis, token });
    }

    it('schickt den Link zum Zurücksetzen nur an das Konto, zeigt ihn der Vertretung nie und meldet es den Betriebs-Admins', async () => {
      await erteilen('weitere', inTagen(5));

      const fertig = await bearbeiten('weitere', { aktion: 'zuruecksetzen', wert: '' });

      expect(fertig.statusCode).toBe(200);
      expect(fertig.body).not.toContain('zugang-wiederherstellen');
      expect(fertig.body).toContain('per Mail');
      const link = gesendet.find((mail) => mail.betreff === 'Zugang zu Ihrem Konto wiederherstellen');
      expect(link?.an).toBe('ziel-m@example.org');
      const token = /zugang-wiederherstellen\/([A-Za-z0-9_-]+)/.exec(link?.text ?? '')?.[1] ?? '';
      expect(fertig.body).not.toContain(token);
      expect(aktionMails().map((mail) => mail.an)).toEqual(['admin@example.org']);
      expect(aktionMails()[0]?.text).toContain('Mia Ziel');
      expect(aktionMails()[0]?.text + (aktionMails()[0]?.html ?? '')).not.toContain('http');
    });

    it('scheitert die Mail mit dem Link, antwortet die Seite mit 502 und dem neutralen Satz ohne Serverbefehl', async () => {
      await erteilen('weitere', inTagen(5));
      linkMailScheitert = true;
      try {
        const fertig = await bearbeiten('weitere', { aktion: 'zuruecksetzen', wert: '' });

        expect(fertig.statusCode).toBe(502);
        expect(fertig.body).toContain('Bis zu einem neuen Link hat das Konto keinen Zugang; bitte das Zurücksetzen später noch einmal auslösen.');
        expect(fertig.body).not.toContain('entsperren');
        expect(fertig.body).not.toContain('zugang-wiederherstellen');
      } finally {
        linkMailScheitert = false;
      }
    });

    it('meldet eine beantragte Adresse und eine Einladung den Betriebs-Admins, ohne Link', async () => {
      await erteilen('weitere', inTagen(5));

      const email = await bearbeiten('weitere', { aktion: 'email', wert: 'neu-m@example.org' });
      const einladung = await senden('weitere', '/einladung', { email: 'eingeladen@example.org', rolle: 'betrieb_mitarbeiter' });

      expect([email.statusCode, einladung.statusCode]).toEqual([303, 200]);
      expect(aktionMails()).toHaveLength(2);
      expect(aktionMails().map((mail) => mail.text).join('\n')).toContain('Rolle: Mitarbeiter');
      expect(aktionMails().every((mail) => !(mail.text + mail.html).includes('http'))).toBe(true);
    });

    it('lässt den Betriebs-Admin unverändert: Link auf der Seite, keine Aktionsmail', async () => {
      const fertig = await bearbeiten('admin', { aktion: 'zuruecksetzen', wert: '' });

      expect(fertig.body).toContain('http://localhost:3000/zugang-wiederherstellen/');
      expect(aktionMails()).toEqual([]);
      expect(gesendet.find((mail) => mail.betreff === 'Zugang zu Ihrem Konto wiederherstellen')).toBeUndefined();
    });

    it('meldet dem Konto selbst das Zurücksetzen durch den Betriebs-Admin: Glocke und Mail, ohne Link (Review M3)', async () => {
      await bearbeiten('admin', { aktion: 'zuruecksetzen', wert: '' });
      await zustellungenAbwarten();

      const mail = gesendet.find((eintrag) => eintrag.betreff === 'Zweiter Faktor Ihres Cockpit-Zugangs zurückgesetzt');
      expect(mail?.an).toBe('ziel-m@example.org');
      expect(mail?.text).not.toContain('http');
      const glocke = await pool.query(`SELECT 1 FROM cockpit.ereignis WHERE schluessel = 'kern.faktor-geaendert' AND betrifft = 'ziel-m' AND daten->>'art' = 'zurueckgesetzt'`);
      expect(glocke.rowCount).toBe(1);
    });

    it('bietet der Betreuung ohne Mailversand kein Zurücksetzen an', async () => {
      await erteilen('weitere', inTagen(5));
      const ohne = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
      await ohne.ready();

      const antwort = await ohne.inject({ method: 'POST', url: '/benutzer/ziel-m/aendern', headers: { ...FORMULAR_KOPF, ...HERKUNFT, cookie: cookies.weitere }, payload: formular({ aktion: 'zuruecksetzen', wert: '' }) });
      await ohne.close();

      expect(antwort.statusCode).toBe(403);
      expect((await pool.query<{ password: string }>(`SELECT password FROM cockpit.account WHERE "userId" = 'ziel-m'`)).rows[0]?.password).toBe('altes-passwort');
    });

    it('zeigt den Link „Betriebs-Admin einladen“ nur ohne aktiven Betriebs-Admin und nie der Vertretung', async () => {
      const mitAdmin = await seite('weitere', '/verwaltung/system/betriebs-admins');
      expect(mitAdmin.body).not.toContain('Betriebs-Admin einladen');
      expect(mitAdmin.body).toContain('solange es keinen aktiven gibt');

      await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = $1`, [ids.admin]);
      try {
        expect((await seite('weitere', '/verwaltung/system/betriebs-admins')).body).toContain('Betriebs-Admin einladen');
        await erteilen('weitere', inTagen(5));
        expect((await seite('weitere', '/verwaltung/system/betriebs-admins')).body).not.toContain('Betriebs-Admin einladen');
      } finally {
        await pool.query(`UPDATE cockpit."user" SET rolle = 'betriebs_admin' WHERE id = $1`, [ids.admin]);
      }
    });
  });
});
