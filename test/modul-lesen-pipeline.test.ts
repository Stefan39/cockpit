/**
 * Die Lesefunktionen `kern.pipeline` für Module mit `code.liest: [pipeline]` (COPI-261, H6). Das Recht `technik_sehen` des
 * angemeldeten Kontos prüft der Kern bei jedem Aufruf; ohne Recht endet die Seite in der neutralen 404.
 *
 * Die Datenbanktests laufen nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { modul, type AnbieterZeile, type JobEreignis, type KernApi, type OffeneFreigabe, type Pauschalen, type PipelineJob, type PipelineLesen, type TicketKalkulation, type VerbrauchSumme } from '../src/modul-api.js';
import type { CodeModul } from '../src/module/code/routen.js';
import { paketAnsicht } from '../src/module/installation-ansicht.js';
import { manifestPruefen, type ModulManifest } from '../src/module/manifest/schema.js';
import type { AnbieterZeile as KernAnbieterZeile } from '../src/pipeline/anbieter.js';
import type { OffeneFreigabe as KernFreigabe } from '../src/pipeline/freigaben.js';
import { ticketKalkulation, type Pauschalen as KernPauschalen, type TicketKalkulation as KernKalkulation } from '../src/pipeline/kalkulation.js';
import type { JobEreignis as KernEreignis, SchmalerJob } from '../src/pipeline/queue.js';
import type { VerbrauchSumme as KernSumme } from '../src/pipeline/verbrauch.js';
import { buildApp } from '../src/server/app.js';
import { kontenLoeschen } from './hilfen.js';
import { CODE, codeModulEintragen, codeOrdner, codeOrdnerEntfernen } from './modul-code-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const KENNUNG = 'pipelineleser';
const BASIS = `/module/${KENNUNG}/seiten`;
const SUMME = 'd'.repeat(64);
const SATZ = 'Dieses Modul liest die Daten der Entwicklungs-Pipeline.';

function rohManifest(liest?: readonly string[]): Record<string, unknown> {
  return {
    manifest: 1,
    kennung: KENNUNG,
    name: 'Pipeline-Leser',
    version: '1.0.0',
    lizenz: 'Apache-2.0',
    herausgeber: 'Beispiel',
    kern: '>=2.0.0',
    art: 'betrieb',
    gruppe: { kennung: 'module', name: 'Module' },
    menue: [],
    widgets: [],
    einstellungen: [],
    rechte: [],
    agenten: [],
    ereignisse: [],
    code: { ...CODE, rollen: ['betriebs_admin', 'betreuer'], ...(liest === undefined ? {} : { liest }) },
  };
}

function manifestMit(liest?: readonly string[]): ModulManifest {
  const geprueft = manifestPruefen(rohManifest(liest));
  if (!geprueft.ok) {
    throw new Error(geprueft.grund);
  }
  return geprueft.manifest;
}

describe('code.liest', () => {
  it('nimmt pipeline', () => {
    expect(manifestMit(['pipeline']).code?.liest).toEqual(['pipeline']);
  });

  it.each([
    ['unbekannter Wert', ['pipeline', 'konten'], 'code.liest.1'],
    ['leer', [], 'code.liest'],
  ])('weist ab und nennt das Feld: %s', (_name, liest, feld) => {
    expect(manifestPruefen(rohManifest(liest))).toEqual({ ok: false, grund: expect.stringContaining(`${feld}: `) as unknown });
  });

  it('steht auf der Prüfseite und ist beim Update als neu markiert', () => {
    expect(paketAnsicht(manifestMit(['pipeline']), {}, manifestMit()).rechte).toContainEqual({ text: SATZ, neu: true });
    expect(paketAnsicht(manifestMit(), {}, undefined).rechte.map((zeile) => zeile.text)).not.toContain(SATZ);
  });

  it('hat in modul-api dieselben Typen wie der Kern', () => {
    expectTypeOf<PipelineJob>().toEqualTypeOf<SchmalerJob>();
    expectTypeOf<JobEreignis>().toEqualTypeOf<Omit<KernEreignis, 'eventId'>>();
    expectTypeOf<OffeneFreigabe>().toEqualTypeOf<KernFreigabe>();
    expectTypeOf<AnbieterZeile>().toEqualTypeOf<KernAnbieterZeile>();
    expectTypeOf<VerbrauchSumme>().toEqualTypeOf<KernSumme>();
    expectTypeOf<Pauschalen>().toEqualTypeOf<KernPauschalen>();
    expectTypeOf<TicketKalkulation>().toEqualTypeOf<KernKalkulation>();
  });
});

describe.skipIf(!testDatenbankUrl)('kern.pipeline (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance | undefined;
  let rolle: Rolle;
  let arbeit: (kern: KernApi) => Promise<unknown>;
  let ergebnis: unknown;
  let fehler: string | undefined;
  let jobId: string;
  let zeitlimitMs: number | undefined;
  /** Hält Anfragen an, bis so viele gleichzeitig im Handler sind. */
  let schranke: ((wer: string) => Promise<void>) | undefined;

  async function starten(manifest = manifestMit(['pipeline'])): Promise<void> {
    await app?.close();
    await pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [KENNUNG]);
    await codeModulEintragen(pool, manifest, SUMME, null);
    const routen = modul({
      routen: [
        {
          methode: 'GET',
          pfad: '/',
          bearbeiten: async (anfrage, kern) => {
            await schranke?.(anfrage.konto.id);
            ergebnis = await arbeit(kern);
            return { art: 'seite', titel: 'Leser', ansicht: 'liste' };
          },
        },
      ],
    }).routen;
    const geladen: CodeModul = { manifest, ordner: codeOrdner({ liste: '<p>Inhalt der Seite</p>' }), routen, summe: SUMME };
    // Ohne Kopfzeile gilt `rolle`; zwei gleichzeitige Anfragen unterscheiden sich durch `x-wer`.
    const zugang = (request: { headers: Record<string, unknown> }): Promise<Zugang> => {
      const wer = request.headers['x-wer'] as Rolle | undefined;
      return Promise.resolve({ angemeldet: true, rolle: wer ?? rolle, zweiterFaktorAktiv: true, benutzerId: wer === undefined ? 'pipeline-konto' : `pipeline-${wer}`, angemeldetSeit: new Date() });
    };
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen: zugang,
        logStrom: new Writable({ write: (_t, _k, fertig) => fertig() }),
        codeLauf: { stand: { nummer: '00000000-0000-4000-8000-000000000000', module: [{ kennung: KENNUNG, version: manifest.version, inhaltSumme: SUMME }] }, ergebnis: { geladen: [geladen], gescheitert: [] } },
        codeModule: [geladen],
        ...(zeitlimitMs === undefined ? {} : { codeZeitlimitMs: zeitlimitMs }),
      },
    );
    await app.ready();
  }

  async function aufrufen(wer: Rolle, was: (kern: KernApi) => Promise<unknown>): Promise<{ status: number; text: string }> {
    rolle = wer;
    ergebnis = undefined;
    arbeit = was;
    const antwort = await app!.inject({ method: 'GET', url: BASIS });
    return { status: antwort.statusCode, text: antwort.body };
  }

  /** Ruft `was` als Betreuer auf und gibt das Ergebnis; ein Fehler steht in `fehler`. */
  async function lesen<T>(was: (pipeline: PipelineLesen) => Promise<T>): Promise<T | undefined> {
    fehler = undefined;
    await aufrufen('betreuer', async (kern) => {
      try {
        return await was(kern.pipeline!);
      } catch (grund) {
        fehler = (grund as Error).message;
        return undefined;
      }
    });
    return ergebnis as T | undefined;
  }

  async function job(ticket: string, status: string, angelegt: string): Promise<string> {
    const zeile = await pool.query<{ id: string }>(
      `INSERT INTO cockpit.pipeline_job (ticket_key, repo, kind, status, payload, created_at, lease_owner, lease_until)
       VALUES ($1, 'beispiel/repo', 'implement', $2::text, '{"titel":"Beispiel"}', $3,
               CASE WHEN $2::text = 'leased' THEN 'runner' END, CASE WHEN $2::text = 'leased' THEN now() END) RETURNING id`,
      [ticket, status, angelegt],
    );
    return zeile.rows[0]!.id;
  }

  const ereignis = (id: string, type: string, data: object = {}): Promise<unknown> => pool.query('INSERT INTO cockpit.pipeline_job_event (job_id, type, data) VALUES ($1, $2, $3)', [id, type, data]);

  const verbrauch = (id: string, ticket: string, tool: string, abrechnung: string, kosten: number | null, zeit: string): Promise<unknown> =>
    pool.query(
      `INSERT INTO cockpit.pipeline_usage (job_id, ticket_key, tool, model, billing, input_tokens, output_tokens, cache_tokens, cost_eur_notional, cost_eur_real, duration_s, created_at)
       VALUES ($1, $2, $3, 'modell', $4, 10, 20, 30, $5, $5, 60, $6)`,
      [id, ticket, tool, abrechnung, kosten, zeit],
    );

  const leeren = async (): Promise<void> => {
    await pool.query(
      'TRUNCATE cockpit.pipeline_usage, cockpit.pipeline_job_event, cockpit.pipeline_job, cockpit.pipeline_provider_state, cockpit.pipeline_repo_config, cockpit.wechselkurs CASCADE',
    );
  };

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ('pipeline-konto', 'Pipeline', 'pipeline@example.org', true, 'betreuer') ON CONFLICT (id) DO NOTHING`,
    );
    await starten();
  });

  beforeEach(async () => {
    await leeren();
    await pool.query(`INSERT INTO cockpit.pipeline_repo_config (repo, quelle) VALUES ('beispiel/repo', 'github')`);
    jobId = await job('BSP-1', 'leased', '2026-01-02T10:00:00Z');
    await job('BSP-2', 'done', '2026-01-03T10:00:00Z');
    await ereignis(jobId, 'status', { nach: 'leased' });
    await ereignis(jobId, 'merge.approval_requested', { pr: 1 });
    await pool.query(`INSERT INTO cockpit.pipeline_provider_state (provider, state) VALUES ('claude', 'ok')`);
  });

  afterAll(async () => {
    await app?.close();
    codeOrdnerEntfernen();
    await leeren();
    await pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [KENNUNG]);
    await kontenLoeschen(pool);
    await pool.end();
  });

  const LESEFUNKTIONEN: readonly (readonly [string, (pipeline: PipelineLesen) => Promise<unknown>])[] = [
    ['jobs', (p) => p.jobs({})],
    ['anzahl', (p) => p.anzahl()],
    ['job', (p) => p.job('00000000-0000-4000-8000-000000000000')],
    ['freigaben', (p) => p.freigaben()],
    ['anbieter', (p) => p.anbieter()],
    ['verbrauch', (p) => p.verbrauch({ von: new Date('2026-01-01'), bis: new Date('2026-01-02') })],
    ['tickets', (p) => p.tickets({ freigabeMin: 5, eskalationMin: 15 })],
    ['usdJeEur', (p) => p.usdJeEur()],
  ];

  it.each(LESEFUNKTIONEN)('%s liest mit technik_sehen', async (_name, was) => {
    const seite = await aufrufen('betreuer', (kern) => was(kern.pipeline!));
    expect(seite.status).toBe(200);
    expect(seite.text).toContain('Inhalt der Seite');
  });

  it.each(LESEFUNKTIONEN)('%s wirft ohne technik_sehen, die Seite endet in der neutralen 404', async (_name, was) => {
    let geworfen = false;
    const seite = await aufrufen('betriebs_admin', async (kern) => {
      try {
        return await was(kern.pipeline!);
      } catch (grund) {
        geworfen = true;
        throw grund;
      }
    });
    expect({ geworfen, status: seite.status, ergebnis }).toEqual({ geworfen: true, status: 404, ergebnis: undefined });
  });

  it.each([
    ['abfängt', (kern: KernApi) => kern.pipeline!.jobs({}).catch(() => 'weiter')],
    ['nicht abwartet', (kern: KernApi) => Promise.resolve(void kern.pipeline!.jobs({}))],
  ])('antwortet mit 404, auch wenn das Modul den Fehler %s', async (_name, was) => {
    const seite = await aufrufen('betriebs_admin', was);
    expect(seite.status).toBe(404);
    expect(seite.text).not.toContain('Inhalt der Seite');
  });

  it('prüft ein aufbewahrtes kern.pipeline mit der laufenden Anfrage, nicht mit der, aus der es stammt', async () => {
    let behalten: PipelineLesen | undefined;
    await aufrufen('betreuer', (kern) => Promise.resolve((behalten = kern.pipeline)));

    await expect(behalten!.jobs({})).rejects.toThrow('nur während einer Anfrage');
    expect((await aufrufen('betriebs_admin', () => behalten!.jobs({}))).status).toBe(404);
    expect(ergebnis).toBeUndefined();
  });

  it('liest nach dem Zeitlimit nichts mehr, auch wenn der Handler weiterläuft', async () => {
    zeitlimitMs = 100;
    await starten();
    let spaeter: Promise<unknown> | undefined;
    const seite = await aufrufen('betreuer', (kern) => {
      spaeter = new Promise((fertig) => setTimeout(fertig, 300)).then(() => kern.pipeline!.jobs({}));
      spaeter.catch(() => undefined);
      return spaeter;
    });

    expect(seite.status).toBe(500);
    await expect(spaeter).rejects.toThrow('nur während einer Anfrage');
    zeitlimitMs = undefined;
    await starten();
  });

  it('trennt zwei gleichzeitige Anfragen verschiedener Konten', async () => {
    const wartende: (() => void)[] = [];
    schranke = () =>
      new Promise<void>((weiter) => {
        wartende.push(weiter);
        if (wartende.length === 2) {
          wartende.forEach((einer) => einer());
        }
      });
    const behalten: PipelineLesen[] = [];
    const gelesen: string[] = [];
    arbeit = async (kern) => {
      behalten.push(kern.pipeline!);
      // Jede Anfrage liest auch über das `kern.pipeline` der anderen: es zählt das Konto, das gerade anfragt.
      await new Promise((fertig) => setImmediate(fertig));
      const jobs = await behalten.at(-1)!.jobs({});
      gelesen.push(...jobs.map((j) => j.ticketKey));
      return jobs;
    };

    const [mit, ohne] = await Promise.all(['betreuer', 'betriebs_admin'].map((wer) => app!.inject({ method: 'GET', url: BASIS, headers: { 'x-wer': wer } })));
    schranke = undefined;

    expect([mit!.statusCode, ohne!.statusCode]).toEqual([200, 404]);
    expect(gelesen).toEqual(['BSP-2', 'BSP-1']);
  });

  it('gibt kern.pipeline nur mit code.liest', async () => {
    await starten(manifestMit());
    await aufrufen('betreuer', (kern) => Promise.resolve('pipeline' in kern));
    expect(ergebnis).toBe(false);
    await starten();
  });

  it('liest Jobs mit letzter Meldung, neueste zuerst, nach Status, Anzahl und Versatz', async () => {
    const alle = await lesen((p) => p.jobs({}));
    expect(alle?.map((j) => [j.ticketKey, j.letzteMeldung])).toEqual([['BSP-2', null], ['BSP-1', 'merge.approval_requested']]);
    expect((await lesen((p) => p.jobs({ status: 'leased' })))?.map((j) => j.ticketKey)).toEqual(['BSP-1']);
    expect((await lesen((p) => p.jobs({ anzahl: 1, ab: 1 })))?.map((j) => j.ticketKey)).toEqual(['BSP-1']);
    expect(await lesen((p) => p.anzahl())).toBe(2);
    expect(await lesen((p) => p.anzahl({ status: 'done' }))).toBe(1);
  });

  it('gibt einen Job schmal aus: titel statt payload, nichts von result, Lease-Inhaber und Ereignis-Kennung', async () => {
    await pool.query(`UPDATE cockpit.pipeline_job SET payload = $2, result = '{"token":"geheim"}' WHERE id = $1`, [jobId, { titel: 'x'.repeat(400), intern: 'geheim' }]);
    const erwartet = ['attempt', 'createdAt', 'id', 'kind', 'leaseUntil', 'maxAttempts', 'repo', 'status', 'ticketKey', 'titel', 'updatedAt'];

    const liste = await lesen((p) => p.jobs({ status: 'leased' }));
    expect(Object.keys(liste![0]!).sort()).toEqual([...erwartet, 'letzteMeldung'].sort());
    expect(liste![0]!.titel).toBe('x'.repeat(300));
    const einer = await lesen((p) => p.job(jobId));
    expect(Object.keys(einer!.job).sort()).toEqual(erwartet);
    expect(Object.keys(einer!.ereignisse[0]!).sort()).toEqual(['data', 'runner', 'ts', 'type']);
    expect(JSON.stringify([liste, einer])).not.toContain('geheim');

    await pool.query(`UPDATE cockpit.pipeline_job SET payload = '{"titel":5}' WHERE id = $1`, [jobId]);
    expect((await lesen((p) => p.job(jobId)))?.job.titel).toBeNull();
  });

  it('liefert ohne anzahl höchstens 100 Jobs, die Gesamtzahl nennt anzahl()', async () => {
    await pool.query(
      `INSERT INTO cockpit.pipeline_job (ticket_key, repo, kind, status, created_at)
       SELECT 'MASSE-' || n, 'beispiel/repo', 'implement', 'done', '2025-01-01'::timestamptz + n * interval '1 second' FROM generate_series(1, 120) AS n`,
    );
    expect((await lesen((p) => p.jobs({})))?.length).toBe(100);
    expect(await lesen((p) => p.anzahl({ status: 'done' }))).toBe(121);
    // Der älteste eines Status bleibt erreichbar.
    expect((await lesen((p) => p.jobs({ status: 'done', anzahl: 1, ab: 120 })))?.map((j) => j.ticketKey)).toEqual(['MASSE-1']);
  });

  it('liest einen Job mit seinen Ereignissen, Freigaben, Anbieter, Tickets und den jüngsten Kurs', async () => {
    const einer = await lesen((p) => p.job(jobId));
    expect(einer?.job.ticketKey).toBe('BSP-1');
    expect(einer?.ereignisse.map((e) => e.type)).toEqual(['status', 'merge.approval_requested']);
    expect((await lesen((p) => p.freigaben()))?.map((f) => f.ticketKey)).toEqual(['BSP-1']);
    expect((await lesen((p) => p.anbieter()))?.map((a) => a.provider)).toEqual(['claude']);
    expect(await lesen((p) => p.tickets({ freigabeMin: 7, eskalationMin: 0 }))).toEqual(await ticketKalkulation(pool, { freigabeMin: 7, eskalationMin: 0 }));

    expect(await lesen((p) => p.usdJeEur())).toBeNull();
    await pool.query(`INSERT INTO cockpit.wechselkurs (tag, usd_je_eur, quelle, gemeldet_von) VALUES ('2026-01-01', 1.1, 'test', 'test'), ('2026-01-02', 1.2, 'test', 'test')`);
    expect(await lesen((p) => p.usdJeEur())).toBe(1.2);
  });

  it('summiert den Verbrauch im Zeitraum wie die Ansicht der Pipeline: je Ticket, Werkzeug und Modell, real nur bei API', async () => {
    await verbrauch(jobId, 'BSP-1', 'claude', 'api', 1.5, '2026-01-01T00:00:00Z');
    await verbrauch(jobId, 'BSP-1', 'claude', 'abo', 2, '2026-01-01T12:00:00Z');
    await verbrauch(jobId, 'BSP-2', 'codex', 'abo', null, '2026-01-01T13:00:00Z');
    await verbrauch(jobId, 'BSP-1', 'claude', 'api', 9, '2026-01-02T00:00:00Z'); // `bis` zählt nicht mehr

    const eins = { inputTokens: 10, outputTokens: 20, cacheTokens: 30, durationS: 60 };
    const heute = { von: new Date('2026-01-01T00:00:00Z'), bis: new Date('2026-01-02T00:00:00Z') };
    expect(await lesen((p) => p.verbrauch(heute))).toEqual({
      zeilen: [
        { ticketKey: 'BSP-1', tool: 'claude', model: 'modell', summe: { laeufe: 2, inputTokens: 20, outputTokens: 40, cacheTokens: 60, costEurNotional: 3.5, costEurReal: 1.5, durationS: 120 } },
        { ticketKey: 'BSP-2', tool: 'codex', model: 'modell', summe: { laeufe: 1, ...eins, costEurNotional: null, costEurReal: null } },
      ],
      gesamt: { laeufe: 3, inputTokens: 30, outputTokens: 60, cacheTokens: 90, costEurNotional: 3.5, costEurReal: 1.5, durationS: 180 },
    });
    expect(await lesen((p) => p.verbrauch({ von: new Date('2025-01-01'), bis: new Date('2025-01-02') }))).toEqual({
      zeilen: [],
      gesamt: { laeufe: 0, inputTokens: 0, outputTokens: 0, cacheTokens: 0, costEurNotional: null, costEurReal: null, durationS: null },
    });
  });

  const tag = new Date('2026-01-01');
  it.each<[string, (p: PipelineLesen) => Promise<unknown>]>([
    ['status', (p) => p.jobs({ status: 'alles' as never })],
    ['anzahl', (p) => p.jobs({ anzahl: 0 })],
    ['anzahl', (p) => p.jobs({ anzahl: 10_001 })],
    ['anzahl', (p) => p.jobs({ anzahl: '5' as never })],
    ['ab', (p) => p.jobs({ ab: -1 })],
    ['ab', (p) => p.jobs({ ab: 1.5 })],
    ['filter', (p) => p.jobs(undefined as never)],
    ['status', (p) => p.anzahl({ status: 'alles' as never })],
    ['zeitraum', (p) => p.verbrauch({ von: new Date('x'), bis: tag })],
    ['zeitraum', (p) => p.verbrauch({ von: '2026-01-01' as never, bis: tag })],
    ['zeitraum', (p) => p.verbrauch({ von: tag, bis: new Date('2025-12-31') })],
    ['zeitraum', (p) => p.verbrauch({ von: tag, bis: new Date('2027-03-01') })],
    ['freigabeMin', (p) => p.tickets({ freigabeMin: 241, eskalationMin: 0 })],
    ['eskalationMin', (p) => p.tickets({ freigabeMin: 0 } as never)],
  ])('weist eine ungültige Eingabe ab und nennt %s', async (feld, was) => {
    expect(await lesen(was)).toBeUndefined();
    expect(fehler).toMatch(new RegExp(`^${feld}: `));
  });

  it('findet zu einer Kennung, die keine ist, keinen Job', async () => {
    expect(await lesen((p) => p.job("' OR 1=1 --"))).toBeUndefined();
    expect(fehler).toBeUndefined();
  });
});
