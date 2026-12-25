/**
 * `kern.pipeline` für Module mit `code.liest: [pipeline]` (COPI-261, H6): die Lesefunktionen der Entwicklungs-Pipeline. Der
 * Modulcode bekommt nur diese Funktionen, nie den Pool des Kerns; Eingaben prüft der Kern.
 *
 * Das Recht `technik_sehen` prüft jeder einzelne Aufruf an dem Konto, dessen Anfrage gerade läuft (`AsyncLocalStorage`): Ein
 * Modul, das `kern.pipeline` über eine Anfrage hinaus behält, liest damit nicht mit den Rechten eines anderen. Fehlt das Recht,
 * merkt sich der Aufruf das, und die Seite endet in der neutralen 404, auch wenn der Code den Fehler abfängt.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type pg from 'pg';
import { hatRecht, type Zugang } from '../../auth/berechtigung.js';
import type { PipelineLesen } from '../../modul-api.js';
import { anbieterLesen } from '../../pipeline/anbieter.js';
import { offeneFreigaben } from '../../pipeline/freigaben.js';
import { juengsterKurs, PAUSCHALE_HOECHSTENS, ticketKalkulation } from '../../pipeline/kalkulation.js';
import { JOB_STATUS, jobsZaehlen, letzteMeldungen, schmaleJobsLesen, schmalenJobLesen, type JobStatus } from '../../pipeline/queue.js';
import { verbrauchImZeitraum } from '../../pipeline/verbrauch.js';

export class PipelineFehler extends Error {}

/** Die laufende Anfrage, soweit die Lesefunktionen sie brauchen. */
export interface PipelineAufruf {
  readonly zugang: Zugang;
  offen: boolean;
  /** Ein Aufruf ist am Recht gescheitert. */
  verweigert: boolean;
}

const laufend = new AsyncLocalStorage<PipelineAufruf>();

/** Führt den Handler eines Moduls als diese Anfrage aus; danach liest nichts mehr, was er angestoßen hat. */
export async function inAufruf<T>(aufruf: PipelineAufruf, arbeit: () => Promise<T>): Promise<T> {
  try {
    return await laufend.run(aufruf, arbeit);
  } finally {
    aufruf.offen = false;
  }
}

function rechtPruefen(): void {
  const aufruf = laufend.getStore();
  if (aufruf === undefined || !aufruf.offen) {
    throw new PipelineFehler('Die Pipeline lässt sich nur während einer Anfrage lesen.');
  }
  if (!hatRecht(aufruf.zugang, 'technik_sehen')) {
    aufruf.verweigert = true;
    throw new PipelineFehler('Die Pipeline liest nur, wer das Recht technik_sehen hat.');
  }
}

/** So viele Jobs liefert `jobs` ohne `anzahl` und höchstens. */
const ANZAHL_STANDARD = 100;
const ANZAHL_HOECHSTENS = 10_000;
const VERSATZ_HOECHSTENS = 1_000_000;
const ZEITRAUM_HOECHSTENS_MS = 400 * 86_400_000;
const KENNUNG = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ganzzahl(name: string, wert: unknown, mindestens: number, hoechstens: number): number {
  if (typeof wert !== 'number' || !Number.isInteger(wert) || wert < mindestens || wert > hoechstens) {
    throw new PipelineFehler(`${name}: erwartet eine ganze Zahl von ${String(mindestens)} bis ${String(hoechstens)}.`);
  }
  return wert;
}

function objekt(name: string, wert: unknown): Record<string, unknown> {
  if (typeof wert !== 'object' || wert === null) {
    throw new PipelineFehler(`${name}: erwartet ein Objekt.`);
  }
  return wert as Record<string, unknown>;
}

function statusWert(status: unknown): JobStatus | undefined {
  if (status !== undefined && !JOB_STATUS.includes(status as JobStatus)) {
    throw new PipelineFehler(`status: erwartet ${JOB_STATUS.join(', ')}.`);
  }
  return status as JobStatus | undefined;
}

function jobFilter(roh: unknown): { status: JobStatus | undefined; limit: number; offset: number } {
  const { status, anzahl, ab } = objekt('filter', roh);
  return {
    status: statusWert(status),
    limit: anzahl === undefined ? ANZAHL_STANDARD : ganzzahl('anzahl', anzahl, 1, ANZAHL_HOECHSTENS),
    offset: ab === undefined ? 0 : ganzzahl('ab', ab, 0, VERSATZ_HOECHSTENS),
  };
}

function zeitraum(roh: unknown): { von: Date; bis: Date } {
  const { von, bis } = objekt('zeitraum', roh);
  const dauer = von instanceof Date && bis instanceof Date ? bis.getTime() - von.getTime() : Number.NaN;
  if (!(dauer >= 0 && dauer <= ZEITRAUM_HOECHSTENS_MS)) {
    throw new PipelineFehler('zeitraum: erwartet von und bis als Zeitpunkte, von nicht nach bis, höchstens 400 Tage.');
  }
  return { von: new Date((von as Date).getTime()), bis: new Date((bis as Date).getTime()) };
}

/**
 * Wer ein `await` vergisst, soll nicht den Prozess beenden: die Ablehnung gilt als gehört, der Aufrufer bekommt dasselbe
 * Versprechen.
 */
export function gehoert<T>(versprechen: Promise<T>): Promise<T> {
  versprechen.catch(() => undefined);
  return versprechen;
}

/** Stellt das Recht vor die Funktion; geprüft wird sofort beim Aufruf, nicht erst beim Abwarten. */
function lesend<A extends unknown[], T>(arbeit: (...werte: A) => Promise<T>): (...werte: A) => Promise<T> {
  return (...werte) =>
    gehoert(
      (async () => {
        rechtPruefen();
        return arbeit(...werte);
      })(),
    );
}

export function pipelineLesen(pool: pg.Pool): PipelineLesen {
  return Object.freeze<PipelineLesen>({
    jobs: lesend(async (filter) => {
      const jobs = await schmaleJobsLesen(pool, jobFilter(filter));
      const meldungen = await letzteMeldungen(pool, jobs.map((job) => job.id));
      return jobs.map((job) => ({ ...job, letzteMeldung: meldungen.get(job.id) ?? null }));
    }),
    anzahl: lesend(async (filter) => jobsZaehlen(pool, { status: statusWert(filter === undefined ? undefined : objekt('filter', filter)['status']) })),
    job: lesend(async (id) => (typeof id === 'string' && KENNUNG.test(id) ? schmalenJobLesen(pool, id) : undefined)),
    freigaben: lesend(() => offeneFreigaben(pool)),
    anbieter: lesend(() => anbieterLesen(pool)),
    verbrauch: lesend(async (roh) => {
      const { von, bis } = zeitraum(roh);
      return verbrauchImZeitraum(pool, von, bis);
    }),
    tickets: lesend(async (pauschalen) => {
      const { freigabeMin, eskalationMin } = objekt('pauschalen', pauschalen);
      return ticketKalkulation(pool, {
        freigabeMin: ganzzahl('freigabeMin', freigabeMin, 0, PAUSCHALE_HOECHSTENS),
        eskalationMin: ganzzahl('eskalationMin', eskalationMin, 0, PAUSCHALE_HOECHSTENS),
      });
    }),
    usdJeEur: lesend(() => juengsterKurs(pool)),
  });
}
