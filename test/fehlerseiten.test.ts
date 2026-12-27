/**
 * Fehlerseiten statt JSON (COPI-280): wer `text/html` annimmt, bekommt außerhalb von `/intern`, `/api` und `/pipeline` eine Seite, alle
 * anderen dasselbe JSON wie bisher. Ohne Datenbank: die Sitzung kommt aus `sitzungLesen`, geworfen wird in Testrouten.
 */
import { PassThrough } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, type AppAbhaengigkeiten } from '../src/server/app.js';

const HTML = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
const GEHEIM = 'relation "cockpit.geheim" /var/lib/postgresql';
const TEXT_500 = 'Da ist etwas schiefgegangen. Versuchen Sie es in ein paar Minuten noch einmal. Bleibt es dabei, geben Sie Ihrem Betreuer Bescheid.';
const TEXT_ABGEWIESEN = 'Die Anfrage wurde nicht ausgeführt. Laden Sie die Seite neu und versuchen Sie es noch einmal.';
const FEST = () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true });

let app: FastifyInstance;
let pool: pg.Pool | undefined;

async function starten(abhaengigkeiten: AppAbhaengigkeiten = { sitzungLesen: FEST }): Promise<FastifyInstance> {
  app = buildApp({ nodeEnv: 'test' }, abhaengigkeiten);
  app.get('/wirft', () => {
    throw new Error(GEHEIM);
  });
  app.get('/pipeline/wirft', () => {
    throw new Error(GEHEIM);
  });
  app.get('/gebremst', () => {
    throw Object.assign(new Error(GEHEIM), {
      statusCode: 429,
      headers: { 'retry-after': '30', 'content-type': 'text/plain', 'cache-control': 'public', 'x-frame-options': 'ALLOWALL' },
    });
  });
  await app.ready();
  return app;
}

afterEach(async () => {
  await app.close();
  await pool?.end();
  pool = undefined;
});

describe('unbekannte Adresse', () => {
  it('zeigt als Seite die neutrale 404 mit dem Weg zur Startseite', async () => {
    await starten();
    const antwort = await app.inject({ method: 'GET', url: '/gibt-es-nicht', headers: HTML });

    expect(antwort.statusCode).toBe(404);
    expect(antwort.headers['content-type']).toContain('text/html');
    expect(antwort.body).toContain('Diese Seite gibt es nicht.');
    expect(antwort.body).toContain('<a href="/">Zur Startseite</a>');
    expect(antwort.body).not.toContain('class="app"');
  });

  it.each([
    ['ohne Accept', '/gibt-es-nicht', {}],
    ['fetch mit */*', '/gibt-es-nicht', { accept: '*/*' }],
    ['Agent mit application/json', '/gibt-es-nicht', { accept: 'application/json' }],
    ['unter /api', '/api/gibt-es-nicht', HTML],
    ['unter /intern', '/intern/unbekannt', HTML],
  ])('antwortet %s wie bisher mit JSON', async (_name, url, headers) => {
    await starten();
    const antwort = await app.inject({ method: 'GET', url, headers });

    expect(antwort.statusCode).toBe(404);
    expect(antwort.body).toBe(JSON.stringify({ message: `Route GET:${url} not found`, error: 'Not Found', statusCode: 404 }));
  });

  it('behält bei HEAD und POST den Status', async () => {
    await starten();

    expect((await app.inject({ method: 'HEAD', url: '/gibt-es-nicht', headers: HTML })).statusCode).toBe(404);
    const post = await app.inject({ method: 'POST', url: '/gibt-es-nicht', headers: HTML });
    expect([post.statusCode, post.body.includes('Diese Seite gibt es nicht.')]).toEqual([404, true]);
  });

  it('bleibt abgemeldet beim Tor', async () => {
    await starten({});
    const antwort = await app.inject({ method: 'GET', url: '/gibt-es-nicht', headers: HTML });

    expect([antwort.statusCode, antwort.headers.location]).toEqual([303, '/anmelden']);
  });
});

describe('Fehler im Handler', () => {
  it('zeigt die 500-Seite ohne Grund und schreibt ihn genau einmal ins Log', async () => {
    const strom = new PassThrough();
    let log = '';
    strom.on('data', (stueck: Buffer) => (log += stueck.toString()));
    await starten({ sitzungLesen: FEST, logStrom: strom });

    const antwort = await app.inject({ method: 'GET', url: '/wirft', headers: HTML });

    expect(antwort.statusCode).toBe(500);
    expect(antwort.headers['content-type']).toContain('text/html');
    expect(antwort.headers['cache-control']).toBe('no-store');
    expect(antwort.body).toContain(TEXT_500);
    expect(antwort.body).not.toMatch(/geheim|postgresql|relation/);
    const fehlerZeilen = log.split('\n').filter((zeile) => zeile.includes('"level":50'));
    expect(fehlerZeilen).toHaveLength(1);
    expect(fehlerZeilen[0]).toContain('cockpit.geheim');
  });

  it('antwortet Aufrufen ohne text/html wie bisher', async () => {
    await starten();
    const antwort = await app.inject({ method: 'GET', url: '/wirft' });

    expect(antwort.statusCode).toBe(500);
    expect(antwort.json()).toEqual({ statusCode: 500, error: 'Internal Server Error', message: GEHEIM });
  });

  it('lässt Fehler unter /pipeline beim JSON, auch mit text/html', async () => {
    await starten();
    const antwort = await app.inject({ method: 'GET', url: '/pipeline/wirft', headers: HTML });

    expect(antwort.statusCode).toBe(500);
    expect(antwort.json()).toEqual({ statusCode: 500, error: 'Internal Server Error', message: GEHEIM });
  });

  it('übernimmt die Header des Fehlers wie Fastify, außer denen der Seite', async () => {
    await starten();

    for (const headers of [HTML, {}]) {
      expect((await app.inject({ method: 'GET', url: '/gebremst', headers })).headers['retry-after']).toBe('30');
    }
    const seite = await app.inject({ method: 'GET', url: '/gebremst', headers: HTML });
    expect(seite.statusCode).toBe(429);
    expect(seite.headers['content-type']).toContain('text/html');
    expect([seite.headers['cache-control'], seite.headers['x-frame-options']]).toEqual(['no-store', 'DENY']);
  });

  it('erscheint ohne Datenbank und ohne Navigation', async () => {
    pool = new pg.Pool({ connectionString: 'postgres://niemand:x@127.0.0.1:1/weg' });
    await starten({ pool, sitzungLesen: () => Promise.reject(new Error(GEHEIM)) });

    const antwort = await app.inject({ method: 'GET', url: '/', headers: HTML });

    expect(antwort.statusCode).toBe(500);
    expect(antwort.body).toContain(TEXT_500);
    expect(antwort.body).not.toContain('class="app"');
    expect(antwort.body).not.toContain('geheim');
  });

  it('wirft nicht selbst, wenn die Vorlage sich nicht darstellen lässt', async () => {
    await starten();
    app.render = () => Promise.reject(new Error('Vorlage fehlt'));

    const antwort = await app.inject({ method: 'GET', url: '/wirft', headers: HTML });

    expect(antwort.statusCode).toBe(500);
    expect(antwort.headers['content-type']).toContain('text/html');
    expect(antwort.body).toContain(TEXT_500);
    expect(antwort.body).not.toMatch(/geheim|Vorlage/);
  });
});

describe('kaputte Anfragen behalten ihren Status', () => {
  it.each([
    [400, 'application/json', '{kaputt'],
    [413, 'application/x-www-form-urlencoded', `a=${'x'.repeat(1_100_000)}`],
    [415, 'application/x-unbekannt', 'a'],
  ])('%i: Seite für den Browser, sonst das JSON wie bisher', async (status, typ, payload) => {
    await starten();
    const anfrage = { method: 'POST' as const, url: '/darstellung', payload };

    const seite = await app.inject({ ...anfrage, headers: { ...HTML, 'content-type': typ } });
    expect(seite.statusCode).toBe(status);
    expect(seite.headers['content-type']).toContain('text/html');
    expect(seite.body).toContain(TEXT_ABGEWIESEN);

    const json = await app.inject({ ...anfrage, headers: { 'content-type': typ } });
    expect(json.statusCode).toBe(status);
    expect(json.json()).toMatchObject({ statusCode: status });
  });

  it.each([
    [400, '/%', 'FST_ERR_BAD_URL'],
    [414, `/module/${'x'.repeat(301)}`, 'FST_ERR_MAX_PARAM_LENGTH'],
  ])('%i: unbrauchbare Adresse', async (status, url, code) => {
    await starten();

    const seite = await app.inject({ method: 'GET', url, headers: HTML });
    expect(seite.statusCode).toBe(status);
    expect(seite.headers['content-type']).toContain('text/html');
    expect(seite.headers['content-security-policy']).toBeDefined();
    expect(seite.body).toContain(TEXT_ABGEWIESEN);
    expect(seite.body).not.toContain(code);

    const json = await app.inject({ method: 'GET', url });
    expect(json.statusCode).toBe(status);
    expect(json.json()).toMatchObject({ error: 'Bad Request', code, statusCode: status });
  });
});
