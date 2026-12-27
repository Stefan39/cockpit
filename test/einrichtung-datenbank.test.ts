/**
 * Der Ersteinrichtungs-Assistent (COPI-259, E10) mit echten Sitzungen gegen die echte Datenbank: Weiterleitung nach dem
 * ersten Faktor, Umstieg bestehender Instanzen (Migration 0070), Domain, SMTP-Testmail, die Rechte.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { einrichtungOffenLesen } from '../src/einrichtung/speicher.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';
import { buildApp } from '../src/server/app.js';
import { geheimnisAusUri } from '../src/server/routes/zwei-faktor.js';
import { FORMULAR_KOPF, formular, kontenLoeschen, kontoEinrichten, protokollMarke, protokollSeit, totpCode } from './hilfen.js';
import { qrAusSeiteLesen } from './qr-lesen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const DOMAIN = 'cockpit.example.org';
const RICHTIG = { host: DOMAIN, origin: `https://${DOMAIN}` };
const FALSCH = { host: 'andere.example.org', origin: 'https://andere.example.org' };
const SEITE = '/einrichtung';
const SERVERTEXT = '535 5.7.8 Authentication failed for geheim-user@smtp.interner-host';

type Wer = 'betreuer' | 'weitere' | 'admin' | 'mitarbeiter';

describe.skipIf(!testDatenbankUrl)('Ersteinrichtungs-Assistent (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let ohneSmtp: FastifyInstance;
  let einrichtung: FastifyInstance;
  const cookies: Record<Wer, string> = { betreuer: '', weitere: '', admin: '', mitarbeiter: '' };
  const ids: Record<Wer, string> = { betreuer: '', weitere: '', admin: '', mitarbeiter: '' };
  const gesendet: Nachricht[] = [];
  let versandFehler: Error | undefined;

  const versand: Mailversand = {
    senden: (nachricht) => {
      if (versandFehler) {
        return Promise.reject(versandFehler);
      }
      gesendet.push(nachricht);
      return Promise.resolve();
    },
  };

  const seite = (wer: Wer, url = SEITE, host = DOMAIN, instanz = app) => instanz.inject({ method: 'GET', url, headers: { cookie: cookies[wer], host } });
  const posten = (wer: Wer, url: string, felder: Record<string, string> = {}, kopf: Record<string, string> = RICHTIG, instanz = app) =>
    instanz.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf, cookie: cookies[wer] }, payload: formular(felder) });
  const zeilen = async () => (await pool.query<{ schritt: string; weg: string; art: string; erledigt_von: string | null }>('SELECT schritt, weg, art, erledigt_von FROM cockpit.einrichtung_schritt ORDER BY id')).rows;
  const erledigt = async (...schritte: string[]) => {
    for (const schritt of schritte) {
      await pool.query(`INSERT INTO cockpit.einrichtung_schritt (schritt, erledigt_von, weg) VALUES ($1, $2, 'assistent')`, [schritt, ids.betreuer]);
    }
  };

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    app = buildApp({ nodeEnv: 'test', cockpitDomain: DOMAIN }, { auth, pool, basisUrl: BASIS_URL, versand });
    ohneSmtp = buildApp({ nodeEnv: 'test', cockpitDomain: DOMAIN }, { auth, pool, basisUrl: BASIS_URL });
    einrichtung = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    await Promise.all([app.ready(), ohneSmtp.ready()]);
    const rollen: Record<Wer, string> = { betreuer: 'betreuer', weitere: 'betreuer', admin: 'betriebs_admin', mitarbeiter: 'betrieb_mitarbeiter' };
    for (const wer of Object.keys(cookies) as Wer[]) {
      const konto = await kontoEinrichten(einrichtung, auth, { email: `${wer}@example.org`, passwort: PASSWORT, name: wer, mitZweitemFaktor: true });
      cookies[wer] = konto.cookie;
      ids[wer] = konto.id;
      await pool.query('UPDATE cockpit."user" SET rolle = $2, betreuer_art = $3 WHERE id = $1', [konto.id, rollen[wer], wer === 'weitere' ? 'weitere' : null]);
    }
    await pool.query('INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von) VALUES ($1, $2)', [ids.weitere, ids.betreuer]);
  }, 90_000);

  beforeEach(async () => {
    gesendet.length = 0;
    versandFehler = undefined;
    await pool.query('DELETE FROM cockpit.einrichtung_schritt');
  });

  afterAll(async () => {
    await Promise.all([app.close(), ohneSmtp.close(), einrichtung.close()]);
    await kontenLoeschen(pool);
    await pool.end();
  });

  describe('Weiterleitung nach dem ersten Faktor', () => {
    async function erstenFaktorEinrichten(email: string, rolle: string): Promise<{ id: string; ort: string | undefined }> {
      const konto = await kontoEinrichten(einrichtung, auth, { email, passwort: PASSWORT, name: email, mitZweitemFaktor: false });
      if (rolle === 'betreuer') {
        await pool.query(`UPDATE cockpit."user" SET rolle = 'betreuer', betreuer_art = 'weitere' WHERE id = $1`, [konto.id]);
        await pool.query('INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von) VALUES ($1, $2)', [konto.id, ids.betreuer]);
      }
      const antwort = await einrichtung.inject({ method: 'POST', url: '/zwei-faktor/einrichten', headers: { ...FORMULAR_KOPF, cookie: konto.cookie }, payload: formular({ passwort: PASSWORT }) });
      const geheimnis = geheimnisAusUri(qrAusSeiteLesen(antwort.body));
      const pruefen = await einrichtung.inject({ method: 'POST', url: '/zwei-faktor/pruefen', headers: { ...FORMULAR_KOPF, cookie: konto.cookie }, payload: formular({ code: await totpCode(auth, geheimnis) }) });
      return { id: konto.id, ort: pruefen.headers.location as string | undefined };
    }

    it('führt einen Betreuer einer frischen Instanz nach dem Faktor zu /einrichtung, andere Rollen zur Übersicht', async () => {
      expect((await erstenFaktorEinrichten('frisch-betreuer@example.org', 'betreuer')).ort).toBe(SEITE);
      expect((await erstenFaktorEinrichten('frisch-mitarbeiter@example.org', 'betrieb_mitarbeiter')).ort).toBe('/');
    });

    it('führt einen Betreuer zur Übersicht, wenn die Einrichtung schon abgeschlossen ist', async () => {
      await erledigt('domain', 'smtp');
      expect((await erstenFaktorEinrichten('spaeter-betreuer@example.org', 'betreuer')).ort).toBe('/');
    });
  });

  describe('Bestehende Instanz nach der Migration', () => {
    it('gilt als eingerichtet: die Migration trägt die Pflichtschritte mit weg=migration ein, der Assistent erscheint nicht', async () => {
      expect(await einrichtungOffenLesen(pool)).toBe(true);
      const sql = readFileSync('db/migrations/0070_einrichtung.up.sql', 'utf8');
      const nachtrag = /INSERT INTO "cockpit"\."einrichtung_schritt"[\s\S]*?;/.exec(sql)?.[0];
      expect(nachtrag).toBeDefined();
      await pool.query(nachtrag ?? '');
      expect((await zeilen()).map((z) => [z.schritt, z.weg, z.erledigt_von]).sort()).toEqual([['domain', 'migration', null], ['smtp', 'migration', null]]);
      expect(await einrichtungOffenLesen(pool)).toBe(false);
      const uebersicht = await seite('betreuer', '/');
      expect(uebersicht.body).not.toContain('Einrichtung abschließen');
    });
  });

  describe('Die Seite', () => {
    it('zeigt dem Betreuer, dem Hauptbetreuer wie der weiteren Betreuer-Person, die sechs Schritte, und schreibt nichts', async () => {
      const marke = await protokollMarke(pool);
      for (const wer of ['betreuer', 'weitere'] as const) {
        const antwort = await seite(wer);
        expect(antwort.statusCode, wer).toBe(200);
        expect(antwort.headers['cache-control']).toBe('no-store');
        for (const titel of ['Domain bestätigen', 'Passkey', 'SMTP-Testmail', 'KI-System', 'Kanäle', 'Betriebs-Admin einladen']) {
          expect(antwort.body, `${wer}: ${titel}`).toContain(titel);
        }
      }
      expect(await zeilen()).toEqual([]);
      expect(await protokollSeit(pool, marke)).toEqual([]);
    });

    it('verweigert dem Betriebs-Admin und dem Mitarbeiter jede Route mit der neutralen 404 und ändert nichts', async () => {
      for (const wer of ['admin', 'mitarbeiter'] as const) {
        expect((await seite(wer)).statusCode, wer).toBe(404);
        for (const url of [`${SEITE}/domain`, `${SEITE}/kanaele`, `${SEITE}/smtp/test`]) {
          expect((await posten(wer, url, { aktion: 'bestaetigen' })).statusCode, `${wer} ${url}`).toBe(404);
        }
      }
      expect(await zeilen()).toEqual([]);
      expect(gesendet).toEqual([]);
    });

    it('lehnt jedes Schreiben ohne Herkunft ab', async () => {
      expect((await posten('betreuer', `${SEITE}/kanaele`, { aktion: 'bestaetigen' }, {})).statusCode).toBe(403);
      expect((await posten('betreuer', `${SEITE}/smtp/test`, {}, {})).statusCode).toBe(403);
      expect(await zeilen()).toEqual([]);
      expect(gesendet).toEqual([]);
    });

    it('zeigt auf der Übersicht einen Hinweis, solange die Einrichtung offen ist, nur dem Betreuer', async () => {
      const betreuer = await seite('betreuer', '/');
      expect(betreuer.body).toContain('Einrichtung abschließen');
      expect(betreuer.body).toContain('href="/einrichtung"');
      expect((await seite('admin', '/')).body).not.toContain('Einrichtung abschließen');
      await erledigt('domain', 'smtp');
      expect((await seite('betreuer', '/')).body).not.toContain('Einrichtung abschließen');
    });
  });

  describe('Domain', () => {
    it('warnt, wenn der Host der Anfrage nicht COCKPIT_DOMAIN ist, und zeigt sonst keine Warnung', async () => {
      const falsch = await seite('betreuer', SEITE, 'andere.example.org');
      expect(falsch.body).toContain(DOMAIN);
      expect(falsch.body).toContain('andere.example.org');
      expect(falsch.body).toContain('Die Adresse in der Adressleiste ist nicht die Ihres Cockpits');
      const richtig = await seite('betreuer');
      expect(richtig.body).not.toContain('Die Adresse in der Adressleiste ist nicht die Ihres Cockpits');
    });

    it('bestätigt nur bei passendem Host (sonst 422 ohne Zeile) und nur einmal', async () => {
      const zuRecht = await posten('betreuer', `${SEITE}/domain`, { aktion: 'bestaetigen' }, FALSCH);
      expect(zuRecht.statusCode).toBe(422);
      expect(zuRecht.body).toContain('Die Adresse in der Adressleiste ist nicht die Ihres Cockpits');
      expect(await zeilen()).toEqual([]);
      for (let i = 0; i < 2; i += 1) {
        const ok = await posten('betreuer', `${SEITE}/domain`, { aktion: 'bestaetigen' });
        expect([ok.statusCode, ok.headers.location]).toEqual([303, SEITE]);
      }
      expect(await zeilen()).toEqual([{ schritt: 'domain', weg: 'assistent', art: 'erledigt', erledigt_von: ids.betreuer }]);
    });

    it('lässt den Schritt ohne COCKPIT_DOMAIN nicht zu', async () => {
      const ohne = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, versand });
      await ohne.ready();
      try {
        const antwort = await seite('betreuer', SEITE, DOMAIN, ohne);
        expect(antwort.body).toContain('COCKPIT_DOMAIN');
        expect((await posten('betreuer', `${SEITE}/domain`, { aktion: 'bestaetigen' }, RICHTIG, ohne)).statusCode).toBe(422);
        expect(await zeilen()).toEqual([]);
      } finally {
        await ohne.close();
      }
    });
  });

  describe('SMTP-Testmail', () => {
    it('ist ohne SMTP nicht möglich, nennt die Umgebungsvariablen und erledigt nichts', async () => {
      const html = (await seite('betreuer', SEITE, DOMAIN, ohneSmtp)).body;
      expect(html).toContain('SMTP_HOST');
      expect(html).toContain('SMTP_FROM');
      expect(html).not.toContain(`${SEITE}/smtp/test`);
      const antwort = await posten('betreuer', `${SEITE}/smtp/test`, {}, RICHTIG, ohneSmtp);
      expect([antwort.statusCode, antwort.headers.location]).toEqual([303, `${SEITE}?test=mail-aus`]);
      expect(await zeilen()).toEqual([]);
    });

    it('erledigt den Schritt nicht, wenn der Versand scheitert, und zeigt nur einen kurzen Code', async () => {
      versandFehler = new Error(SERVERTEXT);
      const antwort = await posten('betreuer', `${SEITE}/smtp/test`);
      expect([antwort.statusCode, antwort.headers.location]).toEqual([303, `${SEITE}?test=mail-fehler`]);
      expect(await zeilen()).toEqual([]);
      const html = (await seite('betreuer', `${SEITE}?test=mail-fehler`)).body;
      expect(html).toContain('mail-fehler');
      for (const geheim of [SERVERTEXT, 'geheim-user', 'interner-host']) {
        expect(html).not.toContain(geheim);
      }
    });

    it('erledigt den Schritt, wenn die Testmail an das eigene Konto ohne Fehler hinausgeht', async () => {
      const antwort = await posten('betreuer', `${SEITE}/smtp/test`);
      expect([antwort.statusCode, antwort.headers.location]).toEqual([303, `${SEITE}?test=mail-ok`]);
      expect(gesendet.map((m) => m.an)).toEqual(['betreuer@example.org']);
      expect(await zeilen()).toEqual([{ schritt: 'smtp', weg: 'assistent', art: 'erledigt', erledigt_von: ids.betreuer }]);
      expect(await einrichtungOffenLesen(pool)).toBe(true);
    });

    it('nimmt SMTP nicht über die allgemeine Bestätigung an', async () => {
      expect((await posten('betreuer', `${SEITE}/smtp`, { aktion: 'bestaetigen' })).statusCode).toBe(422);
      expect(await zeilen()).toEqual([]);
    });
  });

  describe('Übrige Schritte', () => {
    it('schließt den Assistenten ab, sobald Domain und SMTP erledigt sind', async () => {
      await posten('betreuer', `${SEITE}/domain`, { aktion: 'bestaetigen' });
      expect(await einrichtungOffenLesen(pool)).toBe(true);
      await posten('betreuer', `${SEITE}/smtp/test`);
      expect(await einrichtungOffenLesen(pool)).toBe(false);
    });

    it('lässt optionale Schritte überspringen, Pflichtschritte nicht, und merkt sich den Unterschied', async () => {
      expect((await posten('betreuer', `${SEITE}/passkey`, { aktion: 'ueberspringen' })).statusCode).toBe(303);
      expect((await posten('betreuer', `${SEITE}/kanaele`, { aktion: 'bestaetigen' })).statusCode).toBe(303);
      expect((await posten('betreuer', `${SEITE}/domain`, { aktion: 'ueberspringen' })).statusCode).toBe(422);
      expect((await posten('betreuer', `${SEITE}/smtp`, { aktion: 'ueberspringen' })).statusCode).toBe(422);
      expect((await zeilen()).map((z) => [z.schritt, z.art])).toEqual([['passkey', 'uebersprungen'], ['kanaele', 'erledigt']]);
      expect(await einrichtungOffenLesen(pool)).toBe(true);
    });

    it('antwortet auf einen unbekannten Schritt oder eine unbekannte Aktion mit 404 bzw. 422', async () => {
      expect((await posten('betreuer', `${SEITE}/gibt-es-nicht`, { aktion: 'bestaetigen' })).statusCode).toBe(404);
      expect((await posten('betreuer', `${SEITE}/kanaele`, { aktion: 'loeschen' })).statusCode).toBe(422);
      expect(await zeilen()).toEqual([]);
    });

    it('verlinkt Kanäle, bietet die Einladung nur ohne aktiven Betriebs-Admin an und zeigt sonst den Grund', async () => {
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = $1`, [ids.admin]);
      try {
        const ohneAdmin = (await seite('betreuer')).body;
        expect(ohneAdmin).toContain('href="/verwaltung/system/kanaele"');
        expect(ohneAdmin).toContain('href="/einladung"');
      } finally {
        await pool.query(`UPDATE cockpit."user" SET rolle = 'betriebs_admin' WHERE id = $1`, [ids.admin]);
      }
      const mitAdmin = (await seite('betreuer')).body;
      expect(mitAdmin).not.toContain('href="/einladung"');
      expect(mitAdmin).toContain('Ein Betriebs-Admin ist schon da');
    });

    it('zeigt den Stand des KI-Systems als Text, ohne Koordinator als „nicht angebunden"', async () => {
      expect((await seite('betreuer')).body).toContain('nicht angebunden');
    });
  });
});
