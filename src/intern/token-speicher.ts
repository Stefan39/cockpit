/**
 * Die Zugänge der Agenten-API in der Datenbank (COPI-35, Migration 0016).
 *
 * Gespeichert wird nur der SHA-256-Hash des Tokens; den Klartext bekommt genau einmal, wer den Zugang
 * anlegt (`apiTokenAnlegen`). Erzeugen und Widerrufen laufen **in einer Transaktion mit ihrem
 * Protokolleintrag** (COPI-23): kein Zugang ohne Eintrag und kein Widerruf ohne Eintrag. Scheitert der
 * Eintrag, bleibt der Zustand davor bestehen.
 *
 * Ein Token aus der Verwaltung ist an ein Modul und einen Agenten gebunden (COPI-261, `modul-bindung.ts`); die Bindung steht fest.
 */
import type pg from 'pg';
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { inTransaktion } from '../datenbank/transaktion.js';
import type { TokenBindung } from './modul-bindung.js';
import { apiTokenErzeugen, istApiScope, type ApiScope } from './token.js';

/** Ein Zugang, wie ihn Prüfung und Auflistung sehen — nie mit Hash und nie mit Token. */
export interface ApiTokenZeile {
  readonly id: number;
  readonly name: string;
  readonly scopes: readonly ApiScope[];
  readonly erzeugtAm: Date;
  /** Gesetzt, sobald der Zugang widerrufen ist; ein widerrufener Zugang wird nie wieder gültig. */
  readonly widerrufenAm: Date | undefined;
  /** Fehlt bei einem Zugang für alle Module. */
  readonly bindung?: TokenBindung;
  /** Auf die Minute genau; ohne Angabe nie benutzt, soweit bekannt (vor Cockpit 2.10 nicht erfasst). */
  readonly zuletztBenutztAm: Date | undefined;
}

interface Zeile {
  readonly id: number;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly erzeugt_am: Date;
  readonly widerrufen_am: Date | null;
  readonly modul_kennung: string | null;
  readonly agent_kennung: string | null;
  readonly zuletzt_benutzt_am: Date | null;
}

const SPALTEN = 'id::int AS id, name, scopes, erzeugt_am, widerrufen_am, modul_kennung, agent_kennung, zuletzt_benutzt_am';

function zeileLesen(zeile: Zeile): ApiTokenZeile {
  return {
    id: zeile.id,
    name: zeile.name,
    // Die Datenbank lässt nur bekannte Rechte zu (`api_token_scopes_bekannt`).
    scopes: zeile.scopes.filter(istApiScope),
    erzeugtAm: zeile.erzeugt_am,
    widerrufenAm: zeile.widerrufen_am ?? undefined,
    // Die Datenbank lässt nur beide oder keins zu (`api_token_bindung_paarweise`).
    ...(zeile.modul_kennung === null ? {} : { bindung: { modul: zeile.modul_kennung, agent: zeile.agent_kennung ?? '' } }),
    zuletztBenutztAm: zeile.zuletzt_benutzt_am ?? undefined,
  };
}

/** Die Kennung des Zugangs im Protokoll: eine Kennung, keine Adresse und kein Token. */
export function zugangKennung(id: number): string {
  return `api_token_${String(id)}`;
}

export interface NeuerZugang {
  readonly name: string;
  readonly scopes: readonly ApiScope[];
  /** Wer ihn anlegt; ohne Angabe die Konsole. */
  readonly akteur?: string;
  /** Der Zugang gilt dann nur für dieses Modul. */
  readonly bindung?: TokenBindung;
}

export interface AngelegterZugang {
  readonly id: number;
  /** Klartext-Token — steht nur hier, nur einmal. */
  readonly token: string;
}

/** Legt einen Zugang mit seinem Protokolleintrag an, in der Transaktion des Aufrufers. */
export async function apiTokenEintragen(client: pg.PoolClient, zugang: NeuerZugang): Promise<AngelegterZugang> {
  const { token, hash } = apiTokenErzeugen();
  const angelegt = await client.query<{ id: number }>(
    `INSERT INTO cockpit.api_token (name, token_hash, scopes, modul_kennung, agent_kennung)
     VALUES ($1, $2, $3::text[], $4, $5)
     RETURNING id::int AS id`,
    [zugang.name, hash, [...new Set(zugang.scopes)], zugang.bindung?.modul ?? null, zugang.bindung?.agent ?? null],
  );
  const id = angelegt.rows[0]?.id;
  if (id === undefined) {
    throw new Error('Zugang konnte nicht angelegt werden');
  }
  await protokollSchreiben(client, {
    art: 'api_token_erzeugt',
    akteur: zugang.akteur ?? 'konsole',
    ziel: zugangKennung(id),
    einzelheiten: { token_id: id, name: zugang.name, ...(zugang.bindung === undefined ? {} : { modul: zugang.bindung.modul }) },
  });
  return { id, token };
}

export async function apiTokenAnlegen(pool: pg.Pool, zugang: NeuerZugang): Promise<AngelegterZugang> {
  const angelegt = await inTransaktion(pool, (client) => apiTokenEintragen(client, zugang));
  if (angelegt === undefined) {
    throw new Error('Zugang konnte nicht angelegt werden');
  }
  return angelegt;
}

/** Der Zugang zu einem Hash, auch wenn er widerrufen ist — die Prüfung lehnt ihn dann selbst ab. */
export async function apiTokenSuchen(db: Abfrager, hash: string): Promise<ApiTokenZeile | undefined> {
  const ergebnis = await db.query<Zeile>(`SELECT ${SPALTEN} FROM cockpit.api_token WHERE token_hash = $1`, [hash]);
  const zeile = ergebnis.rows[0];
  return zeile === undefined ? undefined : zeileLesen(zeile);
}

export async function apiTokenAuflisten(pool: pg.Pool): Promise<ApiTokenZeile[]> {
  const ergebnis = await pool.query<Zeile>(`SELECT ${SPALTEN} FROM cockpit.api_token ORDER BY id`);
  return ergebnis.rows.map(zeileLesen);
}

/** Alle Zugänge, die an dieses Modul gebunden sind, auch widerrufene, älteste zuerst. */
export async function gebundeneZugaenge(db: Abfrager, modul: string): Promise<ApiTokenZeile[]> {
  const ergebnis = await db.query<Zeile>(`SELECT ${SPALTEN} FROM cockpit.api_token WHERE modul_kennung = $1 ORDER BY id`, [modul]);
  return ergebnis.rows.map(zeileLesen);
}

/** Wie viele gültige Zugänge an jedes Modul gebunden sind; ein Modul ohne einen fehlt. */
export async function gueltigeZugaengeZaehlen(db: Abfrager): Promise<ReadonlyMap<string, number>> {
  const ergebnis = await db.query<{ modul: string; anzahl: number }>(
    'SELECT modul_kennung AS modul, count(*)::int AS anzahl FROM cockpit.api_token WHERE modul_kennung IS NOT NULL AND widerrufen_am IS NULL GROUP BY modul_kennung',
  );
  return new Map(ergebnis.rows.map(({ modul, anzahl }) => [modul, anzahl]));
}

const NUTZUNG_ABSTAND_MS = 60_000;

/** Vermerkt die Nutzung, höchstens einmal je Minute; die Bedingung in der Anweisung gilt auch bei gleichzeitigen Anfragen. */
export async function nutzungVermerken(db: Abfrager, zugang: Pick<ApiTokenZeile, 'id' | 'zuletztBenutztAm'>, jetzt: Date): Promise<void> {
  const grenze = new Date(jetzt.getTime() - NUTZUNG_ABSTAND_MS);
  if (zugang.zuletztBenutztAm !== undefined && zugang.zuletztBenutztAm > grenze) {
    return;
  }
  await db.query('UPDATE cockpit.api_token SET zuletzt_benutzt_am = $2 WHERE id = $1 AND (zuletzt_benutzt_am IS NULL OR zuletzt_benutzt_am <= $3)', [zugang.id, jetzt, grenze]);
}

export type WiderrufErgebnis = 'widerrufen' | 'schon_widerrufen' | 'unbekannt';

/**
 * Widerruft einen Zugang. Ein zweiter Aufruf ändert nichts und schreibt keinen zweiten Eintrag; ein
 * unbekannter Zugang wird gemeldet, nicht angelegt. Mit `bindung` zählt nur ein Zugang genau dieses Moduls und Agenten, jeder andere
 * ist unbekannt.
 */
export async function apiTokenWiderrufen(
  pool: pg.Pool,
  id: number,
  akteur = 'konsole',
  bindung?: TokenBindung,
): Promise<WiderrufErgebnis> {
  const gemeint = 'id = $1 AND ($2::text IS NULL OR (modul_kennung = $2 AND agent_kennung = $3))';
  const werte = [id, bindung?.modul ?? null, bindung?.agent ?? null];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const widerrufen = await client.query(
      `UPDATE cockpit.api_token SET widerrufen_am = now() WHERE ${gemeint} AND widerrufen_am IS NULL RETURNING id`,
      werte,
    );
    if (widerrufen.rowCount === 1) {
      await protokollSchreiben(client, {
        art: 'api_token_widerrufen',
        akteur,
        ziel: zugangKennung(id),
        einzelheiten: { token_id: id },
      });
      await client.query('COMMIT');
      return 'widerrufen';
    }
    const vorhanden = await client.query(`SELECT 1 FROM cockpit.api_token WHERE ${gemeint}`, werte);
    await client.query('COMMIT');
    return vorhanden.rowCount === 1 ? 'schon_widerrufen' : 'unbekannt';
  } catch (fehler) {
    await client.query('ROLLBACK');
    throw fehler;
  } finally {
    client.release();
  }
}
