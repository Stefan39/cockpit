/**
 * Eine Verbindung, auf der das SQL eines Pakets läuft (COPI-261), angemeldet als `<schema>_modul`. Der Code darin gilt als feindlich:
 * Antworten werden nicht gesammelt, und jede Anweisung hat auch hier eine Zeitgrenze, denn eine Funktion kann den Abbruch durch
 * `statement_timeout` abfangen. Auch die Menge der Antwort ist begrenzt, schon am Socket: `pg` baut aus jedem Feld einen Text, bevor es ihn
 * verwirft, und ein zu großes Feld wirft dort, wo es niemand fängt. Danach ist die Verbindung verloren; den Prozess in der Datenbank beendet `ModulRollen.sperren`.
 */
import type { Duplex } from 'node:stream';
import { setTimeout as warten } from 'node:timers/promises';
import pg from 'pg';
import type { Abfrager } from '../auth/protokoll.js';
import { InstallationsFehler } from './rollen.js';

export interface Grenzen {
  /** So lange wartet eine Anweisung auf eine Sperre. */
  readonly sperreMs: number;
  /** So lange läuft eine Anweisung in der Datenbank. */
  readonly anweisungMs: number;
  /** So lange läuft eine ganze Datei, von hier aus gemessen. */
  readonly dateiMs: number;
  /** So viel schickt die Datenbank auf einer Verbindung höchstens zurück. */
  readonly antwortBytes: number;
}

export const STANDARD_GRENZEN: Grenzen = { sperreMs: 15_000, anweisungMs: 5 * 60_000, dateiMs: 10 * 60_000, antwortBytes: 8 * 1024 * 1024 };

const SCHLIESSEN_MS = 5000;

const { escapeLiteral } = pg;

export class ModulVerbindung {
  /** Für Abfragen des Installers auf dieser Verbindung (Katalog, Buchführung). */
  readonly db: Abfrager;
  private zuViel = false;

  constructor(
    private readonly client: pg.Client,
    private readonly grenzen: Grenzen,
  ) {
    this.db = { query: ((text: string, werte?: unknown[]) => this.begrenzt(() => client.query(text, werte))) as Abfrager['query'] };
    // `pg` nennt die Verbindung nicht in seinen Typen. Vor dessen Empfänger eingereiht: mehr als ein Stück über der Grenze sieht er nie.
    const { stream } = (client as unknown as { readonly connection: { readonly stream: Duplex } }).connection;
    let gelesen = 0;
    stream.prependListener('data', (stueck: Buffer) => {
      gelesen += stueck.length;
      if (gelesen > grenzen.antwortBytes) {
        this.zuViel = true;
        stream.destroy();
      }
    });
  }

  /** Prüft, wer angemeldet ist, bevor irgendetwas aus dem Paket läuft, und setzt die Grenzen und die Herkunft für die Buchung. */
  async einrichten(rolle: string, herkunft: string): Promise<void> {
    const wer = await this.db.query<{ passt: boolean }>('SELECT session_user = $1 AND current_user = $1 AS passt', [rolle]);
    if (wer.rows[0]?.passt !== true) {
      throw new InstallationsFehler(`Die Verbindung ist nicht als „${rolle}“ angemeldet; es wurde nichts ausgeführt.`);
    }
    await this.db.query(
      `SELECT pg_catalog.set_config('lock_timeout', $1, false), pg_catalog.set_config('statement_timeout', $2, false), pg_catalog.set_config('fach.herkunft', $3, false)`,
      [String(this.grenzen.sperreMs), String(this.grenzen.anweisungMs), herkunft],
    );
  }

  /** Eine Datei mit eigener Transaktion; danach darf keine offen sein. */
  async datei(sql: string): Promise<void> {
    await this.begrenzt(() => this.verwerfend(sql));
    if (this.client.getTransactionStatus() !== 'I') {
      throw new InstallationsFehler('Die Datei lässt eine Transaktion offen.');
    }
  }

  /**
   * Eine Datei innerhalb der Transaktion des Installers. `EXECUTE` führt keine Anweisung aus, die eine Transaktion beendet: ein `COMMIT` in
   * der Datei scheitert also, bevor es die alten Views kostet. `transaktion` prüft danach trotzdem, dass es noch dieselbe ist.
   */
  async dateiInTransaktion(sql: string, transaktion: string): Promise<void> {
    await this.begrenzt(() => this.verwerfend(`DO ${escapeLiteral(`BEGIN EXECUTE ${escapeLiteral(sql)}; END`)}`));
    if (this.client.getTransactionStatus() !== 'T' || (await this.transaktion()) !== transaktion) {
      throw new InstallationsFehler('Die Datei beendet die Transaktion des Installers.');
    }
  }

  async transaktion(): Promise<string> {
    const ergebnis = await this.db.query<{ id: string }>('SELECT pg_catalog.pg_current_xact_id()::pg_catalog.text AS id');
    return ergebnis.rows[0]?.id ?? '';
  }

  async schliessen(): Promise<void> {
    await Promise.race([this.client.end().catch(() => undefined), warten(SCHLIESSEN_MS, undefined, { ref: false })]);
  }

  /** Ohne Rückruf und mit Empfänger für `row` sammelt `pg` keine Zeilen: eine Datei kann den Speicher des Installers nicht füllen. */
  private verwerfend(sql: string): Promise<void> {
    return new Promise((fertig, scheitern) => {
      const abfrage = new pg.Query(sql);
      abfrage.on('row', () => undefined);
      abfrage.on('end', () => {
        fertig();
      });
      abfrage.on('error', scheitern);
      this.client.query(abfrage);
    });
  }

  private mengePruefen(ursache?: unknown): void {
    if (this.zuViel) {
      throw new InstallationsFehler(`Die Datenbank schickt zu viel zurück (höchstens ${String(this.grenzen.antwortBytes)} Bytes), Verbindung verworfen.`, { cause: ursache });
    }
  }

  private async begrenzt<T>(arbeit: () => Promise<T>): Promise<T> {
    let abgelaufen = false;
    const uhr = setTimeout(() => {
      abgelaufen = true;
      void this.schliessen();
    }, this.grenzen.dateiMs);
    try {
      const ergebnis = await arbeit();
      this.mengePruefen();
      return ergebnis;
    } catch (fehler) {
      this.mengePruefen(fehler);
      throw abgelaufen ? new InstallationsFehler('Zeitgrenze überschritten, Verbindung verworfen.', { cause: fehler }) : modulFehler(fehler);
    } finally {
      clearTimeout(uhr);
    }
  }
}

/** Was auf einer Verbindung des Moduls scheitert, ist ein Grund des Moduls, auch ein Abbruch: den kann sein Code selbst auslösen. */
export function modulFehler(fehler: unknown): InstallationsFehler {
  return fehler instanceof InstallationsFehler ? fehler : new InstallationsFehler(fehler instanceof Error ? fehler.message : 'unbekannter Fehler', { cause: fehler });
}
