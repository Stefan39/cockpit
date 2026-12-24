/**
 * Der Eingriff „Entscheiden" (COPI-91, Migration 0045): Ein Mensch entscheidet über einen Vorgang (etwa einen Treffer des
 * Vorschlags-Laufs), der Agent des Moduls fragt die Entscheidung ab (`GET /intern/vorgaenge/entscheidungen`) und handelt.
 * Das Cockpit schreibt dafür nie in die Fachtabelle (ADR) — die Entscheidung steht in `cockpit.entscheidung`.
 *
 * **Es gilt die jüngste nicht zurückgenommene.** Zurücknehmen markiert die geltende Entscheidung; danach gilt wieder die
 * davor (oder „offen"). Nichts wird gelöscht, jede Entscheidung und jeder Rückzug steht im Protokoll
 * (`entscheidung_getroffen`, `entscheidung_zurueckgenommen`).
 *
 * **Welche Optionen gerade gehen**, bestimmt der Block (`wenn`); der Server prüft es beim Absenden erneut, nicht nur die
 * Seite.
 *
 * Der Entwurf des Agenten (etwa ein Bewerbungsentwurf) kommt aus der Modul-View, über die Spalten von
 * `entscheidung.entwurf` — mit derselben erneuten Katalogprüfung und lesenden Transaktion wie jedes Lesen.
 */
import pg from 'pg';
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { inTransaktion } from '../datenbank/transaktion.js';
import { ENTSCHEIDUNG_OFFEN, type EntscheidungOption } from './block.js';
import { freitextZeichenGueltig } from './freitext.js';
import { modulLesen, type Meldung, type ModulLeseErgebnis } from './liste-detail.js';
import { modulViewPruefen } from './registry.js';
import type { LesbaresModul, ViewZugang } from './view-zugang.js';
import { kontoAnzeigename } from './vorgang-sperre.js';

const { escapeIdentifier } = pg;

/** Eine Entscheidung, wie Detailseite, Liste und Agenten-API sie brauchen. */
export interface Entscheidung {
  readonly id: number;
  readonly vorgangId: string;
  readonly wert: string;
  readonly vonId: string;
  /** Aus dem Konto; gelöscht oder fehlend: `EHEMALIGES_KONTO`. Nie die E-Mail. */
  readonly von: string;
  readonly am: Date;
  /** Die Begründung (COPI-260), falls eine gespeichert wurde. */
  readonly begruendung: string | undefined;
}

interface EntscheidungZeile {
  readonly id: number;
  readonly vorgang_id: string;
  readonly wert: string;
  readonly entschieden_von: string;
  readonly name: string | null;
  readonly geloescht: boolean | null;
  readonly entschieden_am: Date;
  readonly begruendung: string | null;
}

function entscheidungAus(zeile: EntscheidungZeile): Entscheidung {
  return {
    id: zeile.id,
    vorgangId: zeile.vorgang_id,
    wert: zeile.wert,
    vonId: zeile.entschieden_von,
    von: kontoAnzeigename(zeile.name, zeile.geloescht),
    am: zeile.entschieden_am,
    begruendung: zeile.begruendung ?? undefined,
  };
}

/** Die geltenden Entscheidungen eines Moduls, je Vorgang die jüngste nicht zurückgenommene. */
const GELTENDE_SQL = `
  SELECT DISTINCT ON (e.vorgang_id) e.id::int AS id, e.vorgang_id, e.wert, e.entschieden_von, u.name,
         u.geloescht_am IS NOT NULL AS geloescht, e.entschieden_am, b.text AS begruendung
    FROM cockpit.entscheidung e
    LEFT JOIN cockpit."user" u ON u.id = e.entschieden_von
    LEFT JOIN cockpit.entscheidung_begruendung b ON b.entscheidung_id = e.id
   WHERE e.modul_kennung = $1 AND e.zurueckgenommen_am IS NULL`;

/** Die geltende Entscheidung je Vorgang für diese `ids` (Liste und Detailseite); ohne Eintrag: offen. */
export async function geltendeEntscheidungen(db: Abfrager, modul: string, ids: readonly string[]): Promise<Map<string, Entscheidung>> {
  if (ids.length === 0) {
    return new Map();
  }
  const ergebnis = await db.query<EntscheidungZeile>(`${GELTENDE_SQL} AND e.vorgang_id = ANY($2) ORDER BY e.vorgang_id, e.id DESC`, [modul, [...ids]]);
  return new Map(ergebnis.rows.map((zeile) => [zeile.vorgang_id, entscheidungAus(zeile)]));
}

/** Höchstens so viele Entscheidungen liefert die Agenten-API je Abfrage. */
export const ENTSCHEIDUNGEN_HOECHSTENS = 500;

/** Alle geltenden Entscheidungen eines Moduls, jüngste zuerst — für den Agenten. */
export async function alleGeltendenEntscheidungen(db: Abfrager, modul: string): Promise<Entscheidung[]> {
  const ergebnis = await db.query<EntscheidungZeile>(
    `SELECT * FROM (${GELTENDE_SQL} ORDER BY e.vorgang_id, e.id DESC) g ORDER BY g.id DESC LIMIT ${String(ENTSCHEIDUNGEN_HOECHSTENS)}`,
    [modul],
  );
  return ergebnis.rows.map(entscheidungAus);
}

/**
 * Die Optionen, die bei diesem Stand gehen (`wenn`, ohne Angabe nur „offen") und zum Entwurf passen (`entwurf: mit|ohne`,
 * COPI-125; `entwurfDa` ist, ob die Zeile gerade einen Entwurf hat).
 */
export function moeglicheOptionen(optionen: readonly EntscheidungOption[], geltend: string | undefined, entwurfDa: boolean): EntscheidungOption[] {
  const stand = geltend ?? ENTSCHEIDUNG_OFFEN;
  return optionen.filter(
    (option) => (option.wenn ?? [ENTSCHEIDUNG_OFFEN]).includes(stand) && (option.entwurf === undefined || (option.entwurf === 'mit') === entwurfDa),
  );
}

export interface EntscheidungVorgang {
  readonly modul: string;
  readonly vorgangId: string;
}

/** Höchstzahl Zeichen einer Begründung (COPI-260, wie die Prüfung der Tabelle in Migration 0073). */
export const BEGRUENDUNG_HOECHSTENS = 2000;

/** Warum eine Begründung abgelehnt wurde: leer bei Pflicht, zu lang oder mit ungültigen Zeichen (`freitextZeichenGueltig`). */
export type BegruendungFehler = 'fehlt' | 'zu_lang' | 'ungueltig';

export type BegruendungErgebnis = { readonly ok: true; readonly text: string | undefined } | { readonly ok: false; readonly grund: BegruendungFehler };

/**
 * Prüft die Eingabe des Formulars gegen die tatsächlich gewählte Option (COPI-260): ohne `begruendung` an der Option wird
 * sie ignoriert, bei `pflicht` muss echter Text da sein, bei `moeglich` darf er fehlen. Gekürzt, Zeilenumbrüche als `\n`,
 * keine Steuer-, Bidi- oder unsichtbaren Zeichen (der gemeinsame Freitext-Prüfer; U+0000 wäre sonst ein Serverfehler),
 * höchstens `BEGRUENDUNG_HOECHSTENS` Zeichen.
 */
export function begruendungPruefen(option: Pick<EntscheidungOption, 'begruendung'> | undefined, roh: unknown): BegruendungErgebnis {
  if (option?.begruendung === undefined) {
    return { ok: true, text: undefined };
  }
  const text = (typeof roh === 'string' ? roh : '').replace(/\r\n?/g, '\n').trim();
  if (text === '') {
    return option.begruendung === 'pflicht' ? { ok: false, grund: 'fehlt' } : { ok: true, text: undefined };
  }
  if (!freitextZeichenGueltig(text, true)) {
    return { ok: false, grund: 'ungueltig' };
  }
  // Codepunkte zählen wie `char_length` in der Datenbank (Migration 0073), nicht UTF-16-Einheiten wie `text.length`.
  return [...text].length > BEGRUENDUNG_HOECHSTENS ? { ok: false, grund: 'zu_lang' } : { ok: true, text };
}

/**
 * Trifft eine Entscheidung: neue Zeile und Eintrag `entscheidung_getroffen` in einer Transaktion. Der Stand wird in
 * derselben Transaktion gelesen (gesperrt) und muss der sein, den die Seite gezeigt hat (`erwartet`, `offen` ohne
 * Entscheidung) — sonst nichts. So entscheiden zwei gleichzeitige Klicks nicht zweimal.
 */
export async function entscheiden(pool: pg.Pool, vorgang: EntscheidungVorgang, wert: string, erwartet: string, kontoId: string, begruendung?: string): Promise<boolean> {
  const ergebnis = await inTransaktion(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`entscheidung:${vorgang.modul}:${vorgang.vorgangId}`]);
    const geltend = (await geltendeEntscheidungen(client, vorgang.modul, [vorgang.vorgangId])).get(vorgang.vorgangId);
    if ((geltend?.wert ?? ENTSCHEIDUNG_OFFEN) !== erwartet) {
      return undefined;
    }
    const zeile = await client.query<{ id: number }>(
      `INSERT INTO cockpit.entscheidung (modul_kennung, vorgang_id, wert, entschieden_von) VALUES ($1, $2, $3, $4) RETURNING id::int AS id`,
      [vorgang.modul, vorgang.vorgangId, wert, kontoId],
    );
    const id = zeile.rows[0]?.id;
    if (id === undefined) {
      return undefined;
    }
    if (begruendung !== undefined) {
      // Freier Text gehört nicht ins Protokoll (nur Kennungen), sondern in die eigene Tabelle — in derselben Transaktion.
      await client.query('INSERT INTO cockpit.entscheidung_begruendung (entscheidung_id, text) VALUES ($1, $2)', [id, begruendung]);
    }
    await protokollSchreiben(client, { art: 'entscheidung_getroffen', akteur: kontoId, einzelheiten: { entscheidung_id: id } });
    return true;
  });
  return ergebnis === true;
}

/** Nimmt die geltende Entscheidung zurück — nur, wenn es genau die ist, die die Seite gezeigt hat (`entscheidungId`). */
export async function entscheidungZuruecknehmen(pool: pg.Pool, vorgang: EntscheidungVorgang, entscheidungId: number, kontoId: string): Promise<boolean> {
  const ergebnis = await inTransaktion(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`entscheidung:${vorgang.modul}:${vorgang.vorgangId}`]);
    const geltend = (await geltendeEntscheidungen(client, vorgang.modul, [vorgang.vorgangId])).get(vorgang.vorgangId);
    if (geltend?.id !== entscheidungId) {
      return undefined;
    }
    await client.query(`UPDATE cockpit.entscheidung SET zurueckgenommen_von = $2, zurueckgenommen_am = now() WHERE id = $1`, [entscheidungId, kontoId]);
    await protokollSchreiben(client, { art: 'entscheidung_zurueckgenommen', akteur: kontoId, ziel: geltend.vonId, einzelheiten: { entscheidung_id: entscheidungId } });
    return true;
  });
  return ergebnis === true;
}

/** Der Entwurf des Agenten zu einer Zeile (`entscheidung.entwurf`), wie die View ihn liefert. */
export interface EntscheidungEntwurf {
  readonly text: string;
  readonly fassung: number | undefined;
}

/** Der Entwurf einer Zeile; `undefined` im Wert ohne Entwurf, ohne Zeile oder ohne `entwurf` im Block. */
export function entscheidungEntwurfLesen(views: ViewZugang, modul: LesbaresModul, id: string, log?: Meldung): Promise<ModulLeseErgebnis<EntscheidungEntwurf | undefined>> {
  const entwurf = modul.block.entscheidung?.entwurf;
  if (entwurf === undefined) {
    return Promise.resolve({ ok: true, wert: undefined });
  }
  return modulLesen(views, modul, modulViewPruefen, log, 'Entwurf konnte nicht gelesen werden', async (client) => {
    const fassung = entwurf.fassung === undefined ? 'NULL::integer' : `v.${escapeIdentifier(entwurf.fassung)}`;
    const ergebnis = await client.query<{ text: string | null; fassung: number | null }>(
      `SELECT v.${escapeIdentifier(entwurf.spalte)} AS text, ${fassung} AS fassung FROM ${views.relation(modul, modul.block.view)} v WHERE v.id = $1 LIMIT 1`,
      [id],
    );
    const zeile = ergebnis.rows[0];
    return zeile?.text === null || zeile?.text === undefined || zeile.text.trim() === '' ? undefined : { text: zeile.text, fassung: zeile.fassung ?? undefined };
  });
}

/** Ein Eintrag im Verlauf einer Zeile (COPI-260): auch zurückgenommene Entscheidungen, mit Begründung. */
export interface VerlaufEintrag {
  readonly wert: string;
  /** Das Wort der Option (`kurz`); gibt es sie im Block nicht mehr, der gespeicherte Wert. */
  readonly kurz: string;
  readonly von: string;
  readonly am: Date;
  readonly begruendung?: string;
  readonly zurueckgenommenVon?: string;
  readonly zurueckgenommenAm?: Date;
}

interface VerlaufZeile {
  readonly wert: string;
  readonly von: string | null;
  readonly von_geloescht: boolean | null;
  readonly entschieden_am: Date;
  readonly begruendung: string | null;
  readonly zurueck_von: string | null;
  readonly zurueck_geloescht: boolean | null;
  readonly zurueckgenommen_am: Date | null;
}

/** Höchstens so viele Einträge zeigt der Verlauf einer Zeile (die jüngsten); ältere bleiben gespeichert, nur nicht angezeigt. */
export const VERLAUF_HOECHSTENS = 100;

/** Die Entscheidungen einer Zeile, neueste zuerst, auch zurückgenommene (COPI-260), höchstens `VERLAUF_HOECHSTENS`. */
export async function entscheidungsVerlauf(db: Abfrager, vorgang: EntscheidungVorgang, optionen: readonly EntscheidungOption[]): Promise<VerlaufEintrag[]> {
  const ergebnis = await db.query<VerlaufZeile>(
    `SELECT e.wert, u.name AS von, u.geloescht_am IS NOT NULL AS von_geloescht, e.entschieden_am, b.text AS begruendung,
            z.name AS zurueck_von, z.geloescht_am IS NOT NULL AS zurueck_geloescht, e.zurueckgenommen_am
       FROM cockpit.entscheidung e
       LEFT JOIN cockpit."user" u ON u.id = e.entschieden_von
       LEFT JOIN cockpit."user" z ON z.id = e.zurueckgenommen_von
       LEFT JOIN cockpit.entscheidung_begruendung b ON b.entscheidung_id = e.id
      WHERE e.modul_kennung = $1 AND e.vorgang_id = $2
      ORDER BY e.id DESC
      LIMIT ${String(VERLAUF_HOECHSTENS)}`,
    [vorgang.modul, vorgang.vorgangId],
  );
  return ergebnis.rows.map((zeile) => ({
    wert: zeile.wert,
    kurz: optionen.find((option) => option.wert === zeile.wert)?.kurz ?? zeile.wert,
    von: kontoAnzeigename(zeile.von, zeile.von_geloescht),
    am: zeile.entschieden_am,
    ...(zeile.begruendung === null ? {} : { begruendung: zeile.begruendung }),
    ...(zeile.zurueckgenommen_am === null ? {} : { zurueckgenommenVon: kontoAnzeigename(zeile.zurueck_von, zeile.zurueck_geloescht), zurueckgenommenAm: zeile.zurueckgenommen_am }),
  }));
}
