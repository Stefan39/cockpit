/**
 * Die Prüfungen von Modul-Paketen in `cockpit.modul_pruefung` (COPI-261, Migration 0082). Das Cockpit fragt an, der
 * Installer schließt genau einmal ab; die Regeln dafür stehen in der Datenbank.
 */
import type pg from 'pg';
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { inTransaktion } from '../datenbank/transaktion.js';

export type PruefungStatus = 'offen' | 'geprueft' | 'abgelehnt';

/** So lang darf der Grund einer Ablehnung sein (`modul_pruefung_grund_form`); längere werden gekürzt. */
const GRUND_HOECHSTENS = 1000;

export interface PruefungDaten {
  readonly id: number;
  readonly quelle: string;
  readonly version: string;
  readonly status: PruefungStatus;
  readonly commit: string | undefined;
  readonly inhaltSumme: string | undefined;
  readonly manifest: object | undefined;
  /** Was der Installer tun würde. */
  readonly schritte: object | undefined;
  /** Ob die Quelle fremd ist. */
  readonly fremd: boolean | undefined;
  readonly grund: string | undefined;
  readonly angefragtVon: string;
  readonly angefragtAm: Date;
  readonly abgeschlossenAm: Date | undefined;
}

export type PruefungErgebnis =
  | {
      readonly status: 'geprueft';
      readonly commit: string;
      readonly inhaltSumme: string;
      readonly manifest: object;
      readonly schritte: object;
      readonly fremd: boolean;
    }
  | { readonly status: 'abgelehnt'; readonly grund: string };

export interface PruefungAnfrage {
  readonly quelle: string;
  readonly version: string;
  /** Konto-ID. */
  readonly konto: string;
}

async function pruefungEintragen(client: pg.PoolClient, anfrage: PruefungAnfrage): Promise<number> {
  const ergebnis = await client.query<{ id: number }>(
    'INSERT INTO cockpit.modul_pruefung (quelle, version, angefragt_von) VALUES ($1, $2, $3) RETURNING id::int AS id',
    [anfrage.quelle, anfrage.version, anfrage.konto],
  );
  const id = ergebnis.rows[0]?.id;
  if (id === undefined) {
    throw new Error('Prüfung ohne Nummer');
  }
  await protokollSchreiben(client, { art: 'modul_pruefung_angefragt', akteur: anfrage.konto, einzelheiten: { pruefung_id: id } });
  return id;
}

/** `inTransaktion` kennt `undefined` als Abbruch; hier gibt es immer eine Nummer. */
async function mitNummer(pool: pg.Pool, arbeit: (client: pg.PoolClient) => Promise<number>): Promise<number> {
  const id = await inTransaktion(pool, arbeit);
  if (id === undefined) {
    throw new Error('Prüfung ohne Nummer');
  }
  return id;
}

/** Legt die Prüfung als `offen` an, mit Protokolleintrag in derselben Transaktion. */
export async function pruefungAnfragen(pool: pg.Pool, anfrage: PruefungAnfrage): Promise<number> {
  return mitNummer(pool, (client) => pruefungEintragen(client, anfrage));
}

/**
 * Wie `pruefungAnfragen`, aber eine noch offene Prüfung derselben Quelle und Version gilt weiter. Die Zeile des aktiven Moduls
 * `kennung` reiht gleichzeitige Anfragen (ein Doppelklick) hintereinander.
 */
export async function pruefungAnfragenEinmal(pool: pg.Pool, anfrage: PruefungAnfrage, kennung: string): Promise<number> {
  return mitNummer(pool, async (client) => {
    await client.query('SELECT 1 FROM cockpit.modul WHERE kennung = $1 AND aktiv FOR NO KEY UPDATE', [kennung]);
    const offen = await client.query<{ id: number }>(
      `SELECT id::int AS id FROM cockpit.modul_pruefung WHERE status = 'offen' AND quelle = $1 AND version = $2 ORDER BY id DESC LIMIT 1`,
      [anfrage.quelle, anfrage.version],
    );
    return offen.rows[0]?.id ?? pruefungEintragen(client, anfrage);
  });
}

interface Zeile {
  readonly id: number;
  readonly quelle: string;
  readonly version: string;
  readonly status: PruefungStatus;
  readonly commit: string | null;
  readonly inhalt_summe: string | null;
  readonly manifest: object | null;
  readonly schritte: object | null;
  readonly fremd: boolean | null;
  readonly grund: string | null;
  readonly angefragt_von: string;
  readonly angefragt_am: Date;
  readonly abgeschlossen_am: Date | null;
}

export async function pruefungLesen(db: Abfrager, id: number): Promise<PruefungDaten | undefined> {
  const ergebnis = await db.query<Zeile>(
    `SELECT id::int AS id, quelle, version, status, "commit", inhalt_summe, manifest, schritte, fremd, grund,
            angefragt_von, angefragt_am, abgeschlossen_am
       FROM cockpit.modul_pruefung WHERE id = $1`,
    [id],
  );
  const zeile = ergebnis.rows[0];
  if (zeile === undefined) {
    return undefined;
  }
  return {
    id: zeile.id,
    quelle: zeile.quelle,
    version: zeile.version,
    status: zeile.status,
    commit: zeile.commit ?? undefined,
    inhaltSumme: zeile.inhalt_summe ?? undefined,
    manifest: zeile.manifest ?? undefined,
    schritte: zeile.schritte ?? undefined,
    fremd: zeile.fremd ?? undefined,
    grund: zeile.grund ?? undefined,
    angefragtVon: zeile.angefragt_von,
    angefragtAm: zeile.angefragt_am,
    abgeschlossenAm: zeile.abgeschlossen_am ?? undefined,
  };
}

/** Schließt eine offene Prüfung ab; `false`, wenn es keine offene mit dieser Nummer gibt (dann ändert sich nichts). */
export async function pruefungAbschliessen(db: Abfrager, id: number, ergebnis: PruefungErgebnis): Promise<boolean> {
  const werte =
    ergebnis.status === 'geprueft'
      ? [ergebnis.commit, ergebnis.inhaltSumme, JSON.stringify(ergebnis.manifest), JSON.stringify(ergebnis.schritte), ergebnis.fremd, null]
      : [null, null, null, null, null, ergebnis.grund.slice(0, GRUND_HOECHSTENS)];
  const geaendert = await db.query(
    `UPDATE cockpit.modul_pruefung
        SET status = $2, "commit" = $3, inhalt_summe = $4, manifest = $5::jsonb, schritte = $6::jsonb, fremd = $7, grund = $8
      WHERE id = $1 AND status = 'offen'`,
    [id, ergebnis.status, ...werte],
  );
  return (geaendert.rowCount ?? 0) > 0;
}
