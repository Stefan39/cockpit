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
}

export function modul<T extends { readonly routen: readonly ModulRoute[] }>(beschreibung: T): T {
  return beschreibung;
}
