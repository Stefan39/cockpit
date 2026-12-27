/**
 * Die Prüfliste der Agenten eines Moduls (COPI-261): Stand, Vorlagen, Token erzeugen und widerrufen. Der Teil mit echten Anfragen
 * läuft nur mit `TEST_DATABASE_URL`.
 */
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { zustellungenAbwarten } from '../src/ereignisse/melden.js';
import { agentTokenErzeugen } from '../src/intern/agent-token.js';
import { apiTokenAnlegen, apiTokenAuflisten, apiTokenWiderrufen, type ApiTokenZeile } from '../src/intern/token-speicher.js';
import { API_TOKEN_NAME } from '../src/intern/token.js';
import type { Nachricht } from '../src/mail/versand.js';
import { agentenPruefliste, tokenName } from '../src/module/agenten-pruefliste.js';
import { betreuerZugriffSetzen, type BetreuerZugriff } from '../src/module/betreuer-zugriff.js';
import { buildApp } from '../src/server/app.js';
import { betreuerDarf, betreuerZugriffeAbraeumen, ereignisseAbraeumen, FORMULAR_KOPF, formular, protokollMarke, protokollSeit } from './hilfen.js';
import { installationenAbraeumen, KENNUNG, manifestBeispiel, modulInstalliert, SCHEMA } from './modul-installation-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const JETZT = new Date('2026-12-24T12:00:00.000Z');
const STUNDE = 3_600_000;
const KONTO = 'pruefliste-konto';
const SUMME = 'b'.repeat(64);
const HOST = 'cockpit.example';
const EIGENE_HERKUNFT = { host: HOST, origin: `https://${HOST}` };
const BASIS = `/verwaltung/system/module/${KENNUNG}`;
const N8N_HINWEIS = 'n8n trägt beim Import oft vorhandene, falsche Zugänge ein, auch ohne Warnzeichen. Prüfen Sie vor dem ersten Lauf an jedem Knoten den Zugang.';
const NACHGELIEFERT = 'Diese Vorlage liegt nach dem nächsten Update des Moduls hier.';
const INHALT = '\uFEFF{\r\n "name": "Größe 🗂"\r\n}';
const AGENTEN = [
  { kennung: 'helfer', name: '<b>Lagerhelfer</b>', zweck: 'Trägt <i>Bestände</i> ein.', datenbank: true, vorlagen: ['./n8n/ablauf.n8n.json', 'prompt.md'] },
  { kennung: 'zweiter.agent', name: 'Zweiter', zweck: 'Liest mit.', vorlagen: ['prompt.md', 'https://boese.example/x.md'] },
];

function zugangZeile(vorMs?: number, agent = 'helfer'): ApiTokenZeile {
  return {
    id: 1,
    name: agent,
    scopes: ['vorgang_lesen'],
    erzeugtAm: new Date(0),
    widerrufenAm: undefined,
    bindung: { modul: KENNUNG, agent },
    zuletztBenutztAm: vorMs === undefined ? undefined : new Date(JETZT.getTime() - vorMs),
  };
}

describe('agentenPruefliste', () => {
  const manifest = manifestBeispiel({ agenten: AGENTEN });
  const standZu = (zugaenge: ApiTokenZeile[]): string | undefined => agentenPruefliste(manifest, { zugaenge, vorhanden: new Set(), jetzt: JETZT }).agenten[0]?.verbindung.text;

  it.each<[string, ApiTokenZeile[], string]>([
    ['kein Token', [], 'Kein Token'],
    ['nie benutzt', [zugangZeile()], 'Noch nicht gemeldet'],
    ['eben benutzt', [zugangZeile(0)], 'Verbunden, zuletzt gerade eben'],
    ['vor 5 Minuten', [zugangZeile(300_000)], 'Verbunden, zuletzt vor 5 Minuten'],
    ['genau 24 Stunden', [zugangZeile(24 * STUNDE)], 'Verbunden, zuletzt vor 1 Tag'],
    ['länger als 24 Stunden', [zugangZeile(24 * STUNDE + 1)], 'Meldet sich nicht, zuletzt vor 1 Tag'],
    ['zwei Token: das jüngste zählt', [zugangZeile(72 * STUNDE), zugangZeile(), zugangZeile(2 * STUNDE)], 'Verbunden, zuletzt vor 2 Stunden'],
    ['nur ein Token eines anderen Agenten', [zugangZeile(0, 'zweiter.agent')], 'Kein Token'],
  ])('%s', (_name, zugaenge, text) => {
    expect(standZu(zugaenge)).toBe(text);
  });

  it('nummeriert jede Datei einmal und weiß, welche da ist', () => {
    const { agenten } = agentenPruefliste(manifest, { zugaenge: [], vorhanden: new Set(['n8n/ablauf.n8n.json']), jetzt: JETZT });

    expect(agenten.map((agent) => agent.vorlagen)).toEqual([
      [{ nummer: 1, pfad: 'n8n/ablauf.n8n.json', da: true, n8n: true }, { nummer: 2, pfad: 'prompt.md', da: false, n8n: false }],
      [{ nummer: 2, pfad: 'prompt.md', da: false, n8n: false }, { nummer: 3, pfad: 'https:/boese.example/x.md', da: false, n8n: false }],
    ]);
  });

  it('nennt die Datenbankrolle nur beim Agenten mit Datenbank', () => {
    const { agenten } = agentenPruefliste(manifest, { zugaenge: [], vorhanden: new Set(), schema: SCHEMA, jetzt: JETZT });
    expect(agenten.map((agent) => agent.datenbankrolle)).toEqual([`${SCHEMA}_agent`, undefined]);
    // Von Hand eingespielt: niemand hat die Rolle angelegt.
    expect(agentenPruefliste(manifest, { zugaenge: [], vorhanden: new Set(), jetzt: JETZT }).agenten[0]?.datenbankrolle).toBeUndefined();
  });

  it('zeigt Token eines Agenten, den das Modul nicht mehr nennt, eigens', () => {
    const { ohneAgent } = agentenPruefliste(manifest, { zugaenge: [zugangZeile(0, 'frueher'), zugangZeile(0)], vorhanden: new Set(), jetzt: JETZT });
    expect(ohneAgent.map((zugang) => zugang.agent)).toEqual(['frueher']);
  });

  it.each(['helfer', 'zweiter.agent', 'a', `a${'.b_-'.repeat(15)}cd`])('macht aus %s einen gültigen Namen', (kennung) => {
    expect(tokenName(kennung)).toMatch(API_TOKEN_NAME);
  });
});

describe.skipIf(!testDatenbankUrl)('Prüfliste der Agenten (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let rolle: Rolle;
  let angemeldetVorMs: number;
  let vertretungBis: Date | undefined;
  /** Der Betreuer als Hauptbetreuer der Betreiber-Instanz (`betreiberRechte`). */
  let betreiberInstanz: boolean;
  let jetzt: Date;
  let logs: string;
  let mails: Nachricht[];

  const get = (url = `${BASIS}/einrichten`): Promise<LightMyRequestResponse> => app.inject({ method: 'GET', url });
  const post = (url: string, felder: Record<string, string> = {}, kopf: Record<string, string> = EIGENE_HERKUNFT): Promise<LightMyRequestResponse> =>
    app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf }, payload: formular(felder) });
  const bisherAus = (html: string, agent: string): string | undefined => new RegExp(`/agent/${agent}/token"[^>]*>\\s*<input type="hidden" name="bisher" value="(\\d+)"`).exec(html)?.[1];
  const erzeugen = async (agent = 'helfer'): Promise<LightMyRequestResponse> => post(`${BASIS}/agent/${agent}/token`, { bisher: bisherAus((await get()).body, agent) ?? '0' });
  const tokenAus = (html: string): string => /cpk_[A-Za-z0-9_-]{43}/.exec(html)?.[0] ?? '';
  const anzahl = async (): Promise<number> => (await apiTokenAuflisten(pool)).length;
  const ping = (token: string): Promise<LightMyRequestResponse> => app.inject({ method: 'GET', url: '/intern/ping', headers: { authorization: `Bearer ${token}` } });

  async function appBauen(): Promise<void> {
    const zugang = (): Promise<Zugang> =>
      Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: KONTO, angemeldetSeit: new Date(jetzt.getTime() - angemeldetVorMs), ...(vertretungBis === undefined ? {} : { vertretungBis }), ...(betreiberInstanz ? { betreiberInstanz, betreuerArt: 'haupt' as const } : {}) });
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        jetzt: () => jetzt,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen: zugang,
        versand: { senden: (nachricht) => { mails.push(nachricht); return Promise.resolve(); } },
        logStrom: new Writable({ write: (teil, _k, fertig) => { logs += String(teil); fertig(); } }),
      },
    );
    await app.ready();
  }

  async function installiert(ansicht: { readonly art?: string; readonly rollen?: string[]; readonly menuename?: string } = {}): Promise<void> {
    await installationenAbraeumen(pool);
    const basis = manifestBeispiel();
    await modulInstalliert(pool, manifestBeispiel({ agenten: AGENTEN, ...(ansicht.art === undefined ? {} : { art: ansicht.art }), ansicht: { ...basis.ansicht, ...ansicht } }), '1.0.0', SUMME);
  }

  async function abraeumen(): Promise<void> {
    await installationenAbraeumen(pool);
    await ereignisseAbraeumen(pool);
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await pool.query('DELETE FROM cockpit.modul_vorlage');
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle, aktiviert_am, "twoFactorEnabled") VALUES ($1, 'Liste Test', $2, true, 'betriebs_admin', now(), true) ON CONFLICT (id) DO NOTHING`,
      [KONTO, `${KONTO}@example.org`],
    );
  });

  beforeEach(async () => {
    await abraeumen();
    await installiert();
    await pool.query('INSERT INTO cockpit.modul_vorlage (inhalt_summe, pfad, inhalt) VALUES ($1, $2, $3)', [SUMME, 'n8n/ablauf.n8n.json', INHALT]);
    rolle = 'betriebs_admin';
    angemeldetVorMs = 0;
    vertretungBis = undefined;
    betreiberInstanz = false;
    jetzt = new Date();
    logs = '';
    mails = [];
    await appBauen();
  });

  afterEach(async () => {
    await zustellungenAbwarten();
    await app.close();
  });

  afterAll(async () => {
    await abraeumen();
    await pool.query('DELETE FROM cockpit."user" WHERE id = $1', [KONTO]);
    await pool.end();
  });

  describe('die Seite', () => {
    it('zeigt je Agent Zweck, Vorlagen, Token und Datenbankrolle; Fremdtext maskiert und nie verlinkt', async () => {
      const { body } = await get();

      expect(body).toContain('&lt;b&gt;Lagerhelfer&lt;/b&gt;');
      expect(body).toContain('Trägt &lt;i&gt;Bestände&lt;/i&gt; ein.');
      expect(body).not.toMatch(/<b>Lagerhelfer|<i>Best|href="https:\/\/boese/);
      expect(body).toContain(N8N_HINWEIS);
      expect(body.indexOf(N8N_HINWEIS)).toBeLessThan(body.indexOf(`href="${BASIS}/vorlage/1"`));
      expect(body).toContain(NACHGELIEFERT);
      expect(body).not.toContain(`href="${BASIS}/vorlage/2"`);
      expect(body).toContain(`${SCHEMA}_agent`);
      expect(body).toContain(`docker compose exec cockpit-installer node dist/cli/index.js agent-zugang ${KENNUNG}`);
      expect(body.match(/Kein Token/g)).toHaveLength(2);
    });

    it('nennt bei einem Modul ohne Paket keine Datenbankrolle: niemand hat sie angelegt', async () => {
      await installationenAbraeumen(pool);
      const manifest = manifestBeispiel({ agenten: AGENTEN });
      await pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit) VALUES ($1, 1, $2::jsonb, $3::jsonb, 'roh', $4, 'test', true, now())`,
        [KENNUNG, JSON.stringify(manifest.ansicht), JSON.stringify(manifest), 'f'.repeat(64)],
      );
      const { statusCode, body } = await get();

      expect(statusCode).toBe(200);
      expect(body).not.toContain('agent-zugang');
      expect(body).not.toContain('schreibt in die Datenbank');
      expect(body).toContain('Vorlagen gibt es nur bei Modulen aus einem Paket.');
      expect(body).not.toContain(NACHGELIEFERT);
    });

    it('zeigt den Stand der Verbindung aus der letzten Nutzung', async () => {
      const token = tokenAus((await erzeugen()).body);
      expect((await get()).body).toContain('Noch nicht gemeldet');
      expect((await ping(token)).statusCode).toBe(200);
      expect((await get()).body).toContain('Verbunden, zuletzt gerade eben');
      jetzt = new Date(jetzt.getTime() + 3 * 24 * STUNDE);
      expect((await get()).body).toContain('Meldet sich nicht, zuletzt vor 3 Tagen');
    });
  });

  describe('Vorlage herunterladen', () => {
    it('liefert dieselben Bytes als Download', async () => {
      const antwort = await get(`${BASIS}/vorlage/1`);

      expect(antwort.statusCode).toBe(200);
      expect(antwort.rawPayload).toEqual(Buffer.from(INHALT));
      expect(antwort.headers).toMatchObject({
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="ablauf.n8n.json"; filename*=UTF-8''ablauf.n8n.json`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      });
    });

    it.each(['0', '01', '2', '4', '99999999999999999999', '-1', 'x', '1%00'])('Nummer %s: neutrale 404', async (nummer) => {
      expect((await get(`${BASIS}/vorlage/${nummer}`)).statusCode).toBe(404);
    });

    it('ohne Recht 403, bei unbekanntem Modul 404', async () => {
      expect((await get('/verwaltung/system/module/gibt-es-nicht/vorlage/1')).statusCode).toBe(404);
      rolle = 'betrieb_mitarbeiter';
      expect((await get(`${BASIS}/vorlage/1`)).statusCode).toBe(403);
    });
  });

  describe('Token erzeugen', () => {
    it('legt ein gebundenes Token mit genau zwei Rechten an und zeigt es einmal', async () => {
      const marke = await protokollMarke(pool);
      const antwort = await erzeugen('zweiter.agent');
      const token = tokenAus(antwort.body);

      expect([antwort.statusCode, antwort.headers['cache-control']]).toEqual([200, 'no-store']);
      expect((await ping(token)).json()).toEqual({ status: 'ok', name: 'zweiter-agent', scopes: ['vorgang_lesen', 'modul_schreiben'] });
      const [zeile] = await apiTokenAuflisten(pool);
      expect(zeile).toMatchObject({ bindung: { modul: KENNUNG, agent: 'zweiter.agent' }, scopes: ['vorgang_lesen', 'modul_schreiben'] });

      await zustellungenAbwarten();
      const eintraege = await protokollSeit(pool, marke);
      expect(eintraege.map(({ art, akteur }) => ({ art, akteur }))).toEqual([{ art: 'api_token_erzeugt', akteur: KONTO }]);
      const ereignisse = await pool.query('SELECT schluessel, schwere, daten FROM cockpit.ereignis');
      expect(ereignisse.rows).toEqual([{ schluessel: 'kern.agent-token-neu', schwere: 'sicherheit', daten: {} }]);
      expect(mails).toHaveLength(1);
      expect((await get()).body).not.toContain(token);
      expect(JSON.stringify([eintraege, ereignisse.rows, mails, logs])).not.toContain(token.slice(4));
    });

    it('ein zweites Token widerruft das erste nicht; beide stehen da', async () => {
      const erstes = tokenAus((await erzeugen()).body);
      const zweites = tokenAus((await erzeugen()).body);

      expect(zweites).not.toBe(erstes);
      expect([(await ping(erstes)).statusCode, (await ping(zweites)).statusCode]).toEqual([200, 200]);
      expect((await get()).body.match(/\/widerrufen"/g)).toHaveLength(2);
    });

    it('Neuladen der Antwort und doppeltes Absenden erzeugen kein zweites Token', async () => {
      const bisher = bisherAus((await get()).body, 'helfer') ?? '';
      const antworten = await Promise.all([1, 2, 3].map(() => post(`${BASIS}/agent/helfer/token`, { bisher })));

      expect(antworten.map((antwort) => antwort.statusCode).sort()).toEqual([200, 409, 409]);
      expect(antworten.filter((antwort) => tokenAus(antwort.body) !== '')).toHaveLength(1);
      expect((await post(`${BASIS}/agent/helfer/token`, { bisher })).statusCode).toBe(409);
      expect(await anzahl()).toBe(1);
      expect((await pool.query('SELECT 1 FROM cockpit.ereignis')).rowCount).toBe(1);
    });

    it('prüft Modul und Agent beim Schreiben noch einmal: dazwischen abgeschaltet heißt kein Token', async () => {
      const umgebung = { pool, versand: undefined, jetzt: new Date(), log: app.log, betreiberInstanz: false };
      for (const bindung of [{ modul: KENNUNG, agent: 'frueher' }, { modul: 'nicht-aktiv', agent: 'helfer' }]) {
        expect(await agentTokenErzeugen(umgebung, { bindung, zugang: { angemeldet: true, zweiterFaktorAktiv: true, rolle: 'betriebs_admin', benutzerId: 'konto' }, konto: 'konto', bisher: '0' })).toEqual({ ok: false, grund: 'unbekannt' });
      }
      expect(await anzahl()).toBe(0);
    });

    it('ohne die Angabe aus der Seite entsteht keines', async () => {
      expect((await post(`${BASIS}/agent/helfer/token`)).statusCode).toBe(409);
      expect(await anzahl()).toBe(0);
    });

    it.each<[string, Rolle, BetreuerZugriff | undefined, { art?: string; rollen?: string[]; vertretung?: true }, number]>([
      ['Betreuer, Fachmodul ohne Angabe', 'betreuer', undefined, {}, 403],
      ['Betreuer, Fachmodul „aus“', 'betreuer', 'aus', {}, 403],
      ['Betreuer, Fachmodul „lesen“', 'betreuer', 'lesen', {}, 403],
      ['Betreuer, Fachmodul „entscheiden“', 'betreuer', 'entscheiden', {}, 200],
      ['Betreuer als Vertretung, Fachmodul ohne Angabe', 'betreuer', undefined, { vertretung: true }, 403],
      ['Betreuer als Vertretung, Fachmodul „lesen“', 'betreuer', 'lesen', { vertretung: true }, 403],
      ['Betreuer als Vertretung, Fachmodul „entscheiden“', 'betreuer', 'entscheiden', { vertretung: true }, 200],
      ['Betreuer, technisches Modul', 'betreuer', undefined, { art: 'betrieb', rollen: ['betreuer'] }, 200],
      ['Betriebs-Admin, Fachmodul', 'betriebs_admin', undefined, {}, 200],
      ['Betriebs-Admin, technisches Modul nur für die Betreuung', 'betriebs_admin', undefined, { art: 'betrieb', rollen: ['betreuer'] }, 200],
      ['Mitarbeiter', 'betrieb_mitarbeiter', undefined, {}, 403],
    ])('%s: %s', async (_name, wer, stufe, { vertretung, ...ansicht }, status) => {
      await installiert(ansicht);
      vertretungBis = vertretung === undefined ? undefined : new Date(jetzt.getTime() + 24 * STUNDE);
      if (stufe !== undefined) {
        await betreuerDarf(pool, KENNUNG, stufe);
      }
      rolle = wer;

      const antwort = await post(`${BASIS}/agent/helfer/token`, { bisher: '0' });

      expect(antwort.statusCode).toBe(status);
      expect(await anzahl()).toBe(status === 200 ? 1 : 0);
      expect((await pool.query('SELECT 1 FROM cockpit.ereignis')).rowCount).toBe(status === 200 ? 1 : 0);
    });

    it('nimmt der Betriebs-Admin die Freigabe zwischen Lesen und Schreiben zurück, entsteht kein Token', async () => {
      await betreuerDarf(pool, KENNUNG, 'entscheiden');
      rolle = 'betreuer';
      const marke = await protokollMarke(pool);
      const andere = await pool.connect();
      try {
        // Wie `betreuerZugriffSetzen`, nur noch nicht abgeschlossen: die Seite liest vorher noch „entscheiden“.
        await andere.query('BEGIN');
        await andere.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cockpit.modul_betreuer_zugriff:${KENNUNG}`]);
        await andere.query(`INSERT INTO cockpit.modul_betreuer_zugriff (modul_kennung, stufe, weg) VALUES ($1, 'lesen', 'konsole')`, [KENNUNG]);
        let fertig = false;
        const anfrage = post(`${BASIS}/agent/helfer/token`, { bisher: '0' }).finally(() => { fertig = true; });
        await vi.waitUntil(async () => {
          const wartet = await pool.query(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
          return fertig || wartet.rowCount === 1;
        }, { timeout: 5000 });
        await andere.query('COMMIT');
        const antwort = await anfrage;

        expect(antwort.statusCode).toBe(403);
        expect(antwort.body).toContain('Es wurde kein Token erzeugt.');
        // Die Seite zeigt, was jetzt gilt.
        expect(antwort.body).not.toContain('name="bisher"');
      } finally {
        await andere.query('ROLLBACK');
        andere.release();
      }
      expect(await anzahl()).toBe(0);
      expect(await protokollSeit(pool, marke)).toEqual([]);
      expect((await pool.query('SELECT 1 FROM cockpit.ereignis')).rowCount).toBe(0);
      expect(mails).toEqual([]);
    });

    it('lässt sich die Seite mit dem Token nicht anzeigen, sagt die Antwort, dass es eines gibt', async () => {
      const anzeigen = app.render.bind(app);
      vi.spyOn(app, 'render').mockImplementation((vorlage: string, daten?: Record<string, unknown>) => (vorlage === 'verwaltung-modul-token.eta' ? Promise.reject(new Error(`kaputt ${JSON.stringify(daten)}`)) : anzeigen(vorlage, daten)));
      const antwort = await erzeugen();
      const [zeile] = await apiTokenAuflisten(pool);

      expect(antwort.statusCode).toBe(500);
      expect(antwort.body).not.toContain('es wurde nichts geändert');
      expect(antwort.body).toContain(`Token Nr. ${String(zeile?.id)} ist erzeugt und gilt`);
      expect(antwort.body).toContain('Widerrufen Sie es');
      expect(antwort.body).toContain(`href="${BASIS}/einrichten"`);
      expect(antwort.body + logs).not.toContain('cpk_');
    });

    it('zeigt dem Betreuer ohne Freigabe den Grund statt des Knopfs', async () => {
      rolle = 'betreuer';
      const { body } = await get();

      expect(body).toContain('„Lesen und entscheiden“');
      expect(body).not.toContain('Token erzeugen</button>');
      expect(body).not.toContain('name="bisher"');
    });

    const BISHER = 'Token erzeugen kann hier der Betriebs-Admin. Die Betreuung braucht dafür seine Freigabe „Lesen und entscheiden“ für dieses Modul.';
    const BISHER_NACH_KLICK = 'Für dieses Modul braucht die Betreuung dazu die Freigabe „Lesen und entscheiden“ durch den Betriebs-Admin.';
    const SELBST = 'Token erzeugen können Sie, sobald Sie für dieses Modul die Freigabe „Lesen und entscheiden“ setzen, unter <a href="/verwaltung/betrieb/betreuung">Verwaltung → Betrieb und Daten → Betreuung</a>.';
    const beideAntworten = async (): Promise<[string, string]> => {
      const klick = await post(`${BASIS}/agent/helfer/token`, { bisher: '0' });
      expect(klick.statusCode).toBe(403);
      return [(await get()).body, klick.body];
    };

    it('sagt dem Hauptbetreuer der Betreiber-Instanz, wo er die Freigabe selbst setzt', async () => {
      rolle = 'betreuer';
      betreiberInstanz = true;
      const [seite, klick] = await beideAntworten();

      expect(seite).toContain(SELBST);
      expect(seite).not.toContain(BISHER);
      expect(klick).toContain(`Es wurde kein Token erzeugt. ${SELBST}`);
      expect(klick).not.toContain(BISHER_NACH_KLICK);
    });

    it('lässt allen anderen den bisherigen Text, ohne Link', async () => {
      rolle = 'betreuer';
      const [seite, klick] = await beideAntworten();

      expect(seite).toContain(BISHER);
      expect(klick).toContain(`Es wurde kein Token erzeugt. ${BISHER_NACH_KLICK}`);
      expect(seite + klick).not.toContain('Token erzeugen können Sie');
      expect(seite + klick).not.toContain('href="/verwaltung/betrieb/betreuung"');
    });

    it('verlangt eine frische Anmeldung und eine belegte Herkunft', async () => {
      const fremd = await post(`${BASIS}/agent/helfer/token`, { bisher: '0' }, { host: HOST, origin: 'https://boese.example' });
      angemeldetVorMs = 16 * 60_000;
      const alt = await post(`${BASIS}/agent/helfer/token`, { bisher: '0' });

      expect([fremd.statusCode, alt.statusCode]).toEqual([403, 403]);
      // Ohne echte Sitzung (gereichter Zugang) gibt es nichts zu versiegeln; die Bestätigungsseite prüft `bestaetigung-aktion-datenbank`.
      expect(alt.body).toContain('Bitte bestätigen Sie sich zuerst');
      expect(await anzahl()).toBe(0);
    });

    it.each([`${BASIS}/agent/frueher/token`, `${BASIS}/agent/__proto__/token`, `${BASIS}/agent/helfer%00/token`, '/verwaltung/system/module/oberflaeche%00/agent/helfer/token', '/verwaltung/system/module/gibt-es-nicht/agent/helfer/token'])('%s: neutrale 404', async (url) => {
      expect((await post(url, { bisher: '0' })).statusCode).toBe(404);
      expect(await anzahl()).toBe(0);
    });

    it('ohne gespeichertes Ereignis entsteht kein Token', async () => {
      const marke = await protokollMarke(pool);
      await pool.query(`CREATE FUNCTION cockpit.test_ereignis_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'gestoert'; END $$;
        CREATE TRIGGER test_ereignis_scheitert BEFORE INSERT ON cockpit.ereignis FOR EACH ROW EXECUTE FUNCTION cockpit.test_ereignis_scheitert();`);
      try {
        const antwort = await erzeugen();
        expect(antwort.statusCode).toBe(500);
        expect(tokenAus(antwort.body)).toBe('');
      } finally {
        await pool.query('DROP TRIGGER test_ereignis_scheitert ON cockpit.ereignis; DROP FUNCTION cockpit.test_ereignis_scheitert();');
      }
      expect(await anzahl()).toBe(0);
      expect(await protokollSeit(pool, marke)).toEqual([]);
    });
  });

  describe('Betreuer-Zugriff senken', () => {
    const betreuung = async (): Promise<string> => (await get('/verwaltung/betrieb/betreuung')).body.replace(/\s+/g, ' ');

    it('sperrt kein Token, und die Seite des Betriebs-Admins sagt es', async () => {
      expect(await betreuung()).not.toContain('von Agenten');
      const token = tokenAus((await erzeugen()).body);
      expect(await betreuung()).toContain('Für dieses Modul gilt ein Zugang eines Agenten. Eine niedrigere Freigabe sperrt ihn nicht; widerrufen Sie ihn bei Bedarf unter');
      await erzeugen('zweiter.agent');
      await betreuerDarf(pool, KENNUNG, 'entscheiden');
      expect(await betreuerZugriffSetzen(pool, { kennung: KENNUNG, stufe: 'aus' })).toMatchObject({ ok: true, status: 'gesetzt' });

      const html = await betreuung();
      expect(html).toContain('Für dieses Modul gelten 2 Zugänge von Agenten. Eine niedrigere Freigabe sperrt sie nicht; widerrufen Sie sie bei Bedarf unter');
      expect(html).toContain(`<a href="${BASIS}/einrichten">„Einrichten“</a>`);
      expect((await ping(token)).statusCode).toBe(200);
    });

    it.each([
      ['Lagerliste', 'Lagerliste'],
      ['Ideen', 'Lagerliste (im Menü: Ideen)'],
    ])('nennt das Modul beim Namen, im Menü „%s“: %s', async (menuename, name) => {
      await installiert({ menuename });

      expect(await betreuung()).toContain(`<h3 class="bereich-name">${name}</h3>`);
    });

    it('zählt widerrufene Token und die anderer Module nicht', async () => {
      const { id } = await apiTokenAnlegen(pool, { name: 'helfer', scopes: ['vorgang_lesen'], bindung: { modul: KENNUNG, agent: 'helfer' } });
      await apiTokenAnlegen(pool, { name: 'helfer', scopes: ['vorgang_lesen'], bindung: { modul: 'anderes', agent: 'helfer' } });
      await apiTokenAnlegen(pool, { name: 'konsole', scopes: ['vorgang_lesen'] });
      await apiTokenWiderrufen(pool, id);

      expect(await betreuung()).not.toContain('Für dieses Modul gelt');
    });
  });

  describe('Token widerrufen', () => {
    const anlegen = (modul = KENNUNG, agent = 'helfer') => apiTokenAnlegen(pool, { name: 'helfer', scopes: ['vorgang_lesen'], bindung: { modul, agent } });
    const widerrufen = (id: number | string, agent = 'helfer') => post(`${BASIS}/agent/${agent}/token/${String(id)}/widerrufen`);
    const gueltig = async (): Promise<number[]> => (await apiTokenAuflisten(pool)).filter((zeile) => zeile.widerrufenAm === undefined).map((zeile) => zeile.id);

    it('gilt sofort, steht im Protokoll und ein zweites Mal schadet nicht', async () => {
      const { id, token } = await anlegen();
      const marke = await protokollMarke(pool);

      const antwort = await widerrufen(id);

      expect([antwort.statusCode, antwort.headers.location]).toEqual([303, `${BASIS}/einrichten?stand=widerrufen`]);
      expect((await get(antwort.headers.location)).body).toContain('widerrufen');
      expect((await ping(token)).statusCode).toBe(401);
      expect((await widerrufen(id)).statusCode).toBe(303);
      expect((await protokollSeit(pool, marke)).filter((zeile) => zeile.art === 'api_token_widerrufen').map((zeile) => zeile.akteur)).toEqual([KONTO]);
    });

    it('widerruft kein Token eines anderen Moduls oder Agenten und keins der Konsole', async () => {
      const andere = await anlegen('anderes');
      const zweiter = await anlegen(KENNUNG, 'zweiter.agent');
      const konsole = await apiTokenAnlegen(pool, { name: 'konsole', scopes: ['vorgang_lesen'] });

      for (const id of [andere.id, zweiter.id, konsole.id, 999_999, '99999999999999999999', 'x', '0']) {
        expect((await widerrufen(id)).statusCode, String(id)).toBe(404);
      }
      expect((await widerrufen(andere.id, 'helfer%00')).statusCode).toBe(404);
      expect(await gueltig()).toEqual([andere.id, zweiter.id, konsole.id]);
    });

    it('geht auch für einen Agenten, den das Modul nicht mehr nennt', async () => {
      const { id } = await anlegen(KENNUNG, 'frueher');
      expect((await get()).body).toContain(`${BASIS}/agent/frueher/token/${String(id)}/widerrufen`);

      expect((await widerrufen(id, 'frueher')).statusCode).toBe(303);
      expect(await gueltig()).toEqual([]);
    });

    it('darf, wer Module installieren darf, auch ohne Freigabe und ohne frische Anmeldung', async () => {
      const { id } = await anlegen();
      rolle = 'betreuer';
      angemeldetVorMs = STUNDE;
      expect((await widerrufen(id)).statusCode).toBe(303);
      expect(await gueltig()).toEqual([]);
    });

    it('nicht ohne Recht oder mit fremder Herkunft', async () => {
      const { id } = await anlegen();
      expect((await post(`${BASIS}/agent/helfer/token/${String(id)}/widerrufen`, {}, { host: HOST, origin: 'https://boese.example' })).statusCode).toBe(403);
      rolle = 'betrieb_mitarbeiter';
      expect((await widerrufen(id)).statusCode).toBe(403);
      expect(await gueltig()).toEqual([id]);
    });

    it('zeigt widerrufene Token nicht mehr', async () => {
      const { id } = await anlegen();
      await apiTokenWiderrufen(pool, id);
      expect((await get()).body).not.toContain('/widerrufen"');
    });
  });
});
