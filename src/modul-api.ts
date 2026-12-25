/**
 * Die Kern-API für Module mit Code (COPI-261, `code.api: 1`): die Typen und `modul()`. Ein Modul bündelt diese Datei mit,
 * denn zur Laufzeit findet es das Paket des Kerns nicht; sie hat deshalb keine Importe. Vertrag: `docs/modul-code.md`.
 */

export interface ModulRoute {
  readonly methode: 'GET' | 'POST';
  /** Ab `/module/<kennung>/seiten`, etwa `/`, `/neu`, `/:id`. */
  readonly pfad: string;
  /** Ein in `rechte` deklariertes Recht des Moduls; bei `POST` Pflicht. */
  readonly recht?: string;
  readonly bearbeiten: (anfrage: ModulAnfrage, kern: KernApi) => Promise<ModulAntwort>;
}

export interface ModulAnfrage {
  readonly parameter: Readonly<Record<string, string>>;
  readonly abfrage: Readonly<Record<string, string>>;
  /** Bei `GET` leer. */
  readonly formular: Readonly<Record<string, string>>;
  readonly konto: { readonly id: string; readonly name: string };
}

export type ModulAntwort =
  | { readonly art: 'seite'; readonly titel: string; readonly ansicht: string; readonly daten?: object }
  /** Nur auf eigene Seiten, ab `/module/<kennung>/seiten`. */
  | { readonly art: 'weiter'; readonly pfad: string }
  | { readonly art: 'nicht-gefunden' };

export interface KernApi {
  /** Nur bei Modulen mit `ansicht`: ohne sie hat das Modul keine Datenbank, und die Angabe fehlt ganz. */
  readonly db: {
    query<T>(sql: string, werte?: readonly unknown[]): Promise<{ rows: T[] }>;
    transaktion<T>(arbeit: (db: Pick<KernApi['db'], 'query'>) => Promise<T>): Promise<T>;
  };
  /** Die eigenen Einstellungen, auch Secrets; Ungesetztes fehlt. */
  einstellungen(): Promise<Readonly<Record<string, string | number | boolean>>>;
  /** Löst eine in `ereignisse` deklarierte Art aus. */
  ereignis(kennung: string, daten: Readonly<Record<string, string | number | boolean>>): Promise<void>;
  /** Höchstens 200 Zeichen in einer Zeile; Modul und Konto setzt der Kern. */
  protokoll(text: string): Promise<void>;
  /** Nur mit `code.liest: [pipeline]`. */
  readonly pipeline?: PipelineLesen;
}

export type JobStatus = 'queued' | 'leased' | 'done' | 'failed' | 'parked';

/** Ein Job, schmal: ohne `payload` und `result` und ohne den Lease-Inhaber. */
export interface PipelineJob {
  readonly id: string;
  readonly ticketKey: string;
  readonly repo: string;
  readonly kind: 'implement' | 'rework' | 'review:codex' | 'review:gemini' | 'review:copilot';
  readonly status: JobStatus;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly leaseUntil: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** `payload.titel`, wenn es Text ist, höchstens 300 Zeichen. */
  readonly titel: string | null;
}

export interface JobEreignis {
  readonly runner: string | null;
  readonly ts: Date;
  readonly type: string;
  readonly data: Record<string, unknown>;
}

export interface OffeneFreigabe {
  readonly jobId: string;
  readonly ticketKey: string;
  readonly repo: string;
  readonly titel: string | null;
  readonly pr: unknown;
  readonly prUrl: unknown;
  readonly headSha: unknown;
  readonly runden: number | null;
  readonly angefragtAm: Date;
}

export interface AnbieterZeile {
  readonly provider: 'claude' | 'codex' | 'gemini' | 'copilot';
  readonly state: 'ok' | 'exhausted' | 'disabled';
  readonly until: Date | null;
  readonly updatedAt: Date;
}

/** Summen über mehrere Läufe; Kosten sind `null`, wenn keine Zeile einen Wert hatte. */
export interface VerbrauchSumme {
  readonly laeufe: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheTokens: number;
  readonly costEurNotional: number | null;
  readonly costEurReal: number | null;
  readonly durationS: number | null;
}

export interface VerbrauchZeile {
  readonly ticketKey: string;
  readonly tool: string;
  readonly model: string | null;
  readonly summe: VerbrauchSumme;
}

/** Minuten, die je Freigabe und je Eskalation zum erfassten Aufwand kommen; je 0 bis 240. */
export interface Pauschalen {
  readonly freigabeMin: number;
  readonly eskalationMin: number;
}

export interface TicketKalkulation {
  readonly ticketKey: string;
  readonly aufgabentyp: 'bugfix' | 'feature' | 'skript' | 'wordpress-plugin' | 'datenkonvertierung' | 'doku' | null;
  readonly stack: readonly string[];
  readonly geaenderteZeilen: number | null;
  readonly minutenErfasst: number;
  readonly freigaben: number;
  readonly eskalationen: number;
  readonly minutenPauschale: number;
  readonly minutenGesamt: number;
  readonly reviewRunden: number;
  readonly nacharbeitRunden: number;
  readonly konfliktRunden: number;
  readonly ergebnis: 'gemergt' | 'abgebrochen' | 'eskaliert' | 'offen';
  readonly costEurNotional: number | null;
  readonly costEurReal: number | null;
}

/**
 * Die Pipeline, rein lesend. Jeder Aufruf braucht bei der laufenden Anfrage das Recht `technik_sehen`; ohne es wirft er, und
 * die Seite endet in der neutralen 404.
 */
export interface PipelineLesen {
  /** Neueste zuerst; ohne `anzahl` höchstens 100, sonst höchstens 10 000. `letzteMeldung` ist die Art des jüngsten Ereignisses. */
  jobs(filter: { status?: JobStatus; anzahl?: number; ab?: number }): Promise<(PipelineJob & { letzteMeldung: string | null })[]>;
  /** Wie viele Jobs es gibt, ohne Grenze; mit `status` nur die dieses Status. */
  anzahl(filter?: { status?: JobStatus }): Promise<number>;
  job(id: string): Promise<{ job: PipelineJob; ereignisse: JobEreignis[] } | undefined>;
  freigaben(): Promise<OffeneFreigabe[]>;
  anbieter(): Promise<AnbieterZeile[]>;
  /** Läufe ab `von` bis vor `bis`, höchstens 400 Tage; je Ticket, Werkzeug und Modell, dazu die Gesamtsumme. */
  verbrauch(zeitraum: { von: Date; bis: Date }): Promise<{ zeilen: VerbrauchZeile[]; gesamt: VerbrauchSumme }>;
  tickets(pauschalen: Pauschalen): Promise<TicketKalkulation[]>;
  /** Der jüngste Kurs; `null`, wenn keiner bekannt ist. */
  usdJeEur(): Promise<number | null>;
}

export function modul<T extends { readonly routen: readonly ModulRoute[] }>(beschreibung: T): T {
  return beschreibung;
}
