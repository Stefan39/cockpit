/**
 * Der Eingriff „Erfassen" (COPI-260, E3, Migration 0074): Ein Mensch legt im Cockpit einen neuen Eintrag an (etwa eine
 * Idee), der Agent des Moduls holt ihn ab (`GET /intern/vorgaenge/erfassungen`), schreibt ihn in sein eigenes Schema und
 * quittiert mit der Vorgangs-ID. Das Cockpit schreibt dafür nie in die Fachtabelle (ADR) — die Erfassung steht in
 * `cockpit.erfassung`, bis der Agent sie übernommen hat; danach steht der Eintrag in der View des Moduls.
 *
 * **Nur deklarierte Felder.** Das Formular schickt jedes Feld als `feld_<name>`, dazu nur die Bestätigung (`bis`, `token`).
 * Jedes andere Feld lässt die ganze Erfassung scheitern, statt still zu verschwinden (Review Focus 3): wer ein Feld
 * schickt, das der Block nicht kennt, hat ein anderes Formular vor sich als der Server.
 *
 * **Nie löschen.** Kein Bearbeiten, kein Löschen durch Menschen; ein Betriebs-Admin kann eine offene Erfassung verwerfen
 * (`geloescht_am`/`geloescht_von`). Jeder Schritt steht im Protokoll, nur mit der Nummer, nie mit einem Feldwert.
 */
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { inTransaktion } from '../datenbank/transaktion.js';
import type pg from 'pg';
import type { ErfassenFeld, ModulErfassen } from './block.js';
import { freitextZeichenGueltig } from './freitext.js';
import { kontoAnzeigename } from './vorgang-sperre.js';

/** Das Präfix der Formularfelder: `feld_<name>`, damit kein Feldname mit `bis` oder `token` der Bestätigung kollidiert. */
export const ERFASSUNG_FELD_PRAEFIX = 'feld_';

/** Die Felder der signierten Bestätigung — die einzigen erlaubten Formularfelder neben den deklarierten. */
const STEUERFELDER: readonly string[] = ['bis', 'token'];

/** Höchstzahl Zeichen je Feldtyp (E3): `text` eine Zeile, `langtext` ein längerer Text. */
export const ERFASSUNG_HOECHSTENS: Readonly<Record<'text' | 'langtext', number>> = { text: 200, langtext: 10_000 };

/** Die Nummer einer Erfassung in Adresse und API: eine positive ganze Zahl. */
export const ERFASSUNG_NUMMER = /^[1-9][0-9]{0,15}$/;

export type ErfassungFehler = 'fehlt' | 'zu_lang' | 'ungueltig';

export type ErfassungPruefung =
  | { readonly ok: true; readonly werte: Readonly<Record<string, string>>; readonly eingabe: Readonly<Record<string, string>> }
  | {
      readonly ok: false;
      /** Je Feldname der Grund. */
      readonly fehler: Readonly<Record<string, ErfassungFehler>>;
      /** Das Formular enthielt Felder, die der Block nicht kennt. */
      readonly unbekannt: boolean;
      /** Was der Mensch eingegeben hat, je Feldname — die Seite zeigt es wieder (ohne U+0000). */
      readonly eingabe: Readonly<Record<string, string>>;
    };

/** Ein Feld prüfen: der bereinigte Wert (leer = nicht angegeben) oder der Grund der Ablehnung. */
function feldPruefen(feld: ErfassenFeld, roh: unknown): { readonly wert: string } | { readonly fehler: ErfassungFehler } {
  if (roh !== undefined && typeof roh !== 'string') {
    return { fehler: 'ungueltig' };
  }
  // Postgres nimmt U+0000 weder in text noch in jsonb an (22021): ein solcher Wert ist ungültig, nicht ein Serverfehler.
  if (roh?.includes('\u0000') === true) {
    return { fehler: 'ungueltig' };
  }
  const text = feld.typ === 'langtext' ? (roh ?? '').replace(/\r\n?/g, '\n').trim() : (roh ?? '').trim();
  if (text === '') {
    return feld.pflicht === false ? { wert: '' } : { fehler: 'fehlt' };
  }
  if (feld.typ === 'auswahl') {
    return feld.werte?.includes(text) === true ? { wert: text } : { fehler: 'ungueltig' };
  }
  // Der gemeinsame Freitext-Prüfer: `text` einzeilig, `langtext` mit `\n`.
  if (!freitextZeichenGueltig(text, feld.typ === 'langtext')) {
    return { fehler: 'ungueltig' };
  }
  return [...text].length > ERFASSUNG_HOECHSTENS[feld.typ] ? { fehler: 'zu_lang' } : { wert: text };
}

/**
 * Prüft ein abgeschicktes Formular gegen den Abschnitt `erfassen` des Blocks — der Server, nicht die Seite (E3, Review
 * Focus 3): nur deklarierte Felder, Pflichtfelder gefüllt, Längen, Auswahl aus der Liste, keine Steuer-, Bidi- oder unsichtbaren Zeichen
 * (`freitextZeichenGueltig`). Leere freiwillige Felder fehlen in `werte`.
 */
export function erfassungPruefen(erfassen: ModulErfassen, rumpf: Readonly<Record<string, unknown>>): ErfassungPruefung {
  const deklariert = new Set(erfassen.felder.map((feld) => `${ERFASSUNG_FELD_PRAEFIX}${feld.name}`));
  const unbekannt = Object.keys(rumpf).some((schluessel) => !deklariert.has(schluessel) && !STEUERFELDER.includes(schluessel));
  const werte: Record<string, string> = {};
  const fehler: Record<string, ErfassungFehler> = {};
  const eingabe: Record<string, string> = {};
  for (const feld of erfassen.felder) {
    const roh = rumpf[`${ERFASSUNG_FELD_PRAEFIX}${feld.name}`];
    eingabe[feld.name] = typeof roh === 'string' ? roh.replaceAll('\u0000', '').replace(/\r\n?/g, '\n') : '';
    const geprueft = feldPruefen(feld, roh);
    if ('fehler' in geprueft) {
      fehler[feld.name] = geprueft.fehler;
    } else if (geprueft.wert !== '') {
      werte[feld.name] = geprueft.wert;
    }
  }
  return unbekannt || Object.keys(fehler).length > 0 ? { ok: false, fehler, unbekannt, eingabe } : { ok: true, werte, eingabe };
}

/** Eine offene Erfassung, wie Kasten und Agenten-API sie brauchen. */
export interface Erfassung {
  readonly id: string;
  readonly werte: Readonly<Record<string, string>>;
  readonly vonId: string;
  /** Aus dem Konto; gelöscht oder fehlend: `EHEMALIGES_KONTO`. Nie die E-Mail. */
  readonly von: string;
  readonly am: Date;
}

interface ErfassungZeile {
  readonly id: string;
  readonly werte: Record<string, string>;
  readonly erfasst_von: string;
  readonly name: string | null;
  readonly geloescht: boolean | null;
  readonly erfasst_am: Date;
}

/** Höchstens so viele offene Erfassungen liefern Agenten-API und Kasten je Abfrage (älteste zuerst). */
export const ERFASSUNGEN_HOECHSTENS = 200;

/**
 * Die offenen (weder übernommenen noch verworfenen) Erfassungen eines Moduls, älteste zuerst (nach Nummer, passend zum Index
 * `erfassung_offen`); mit `von` nur die dieses Kontos (der Kasten eines Mitarbeiters).
 */
export async function offeneErfassungen(db: Abfrager, modul: string, von?: string): Promise<Erfassung[]> {
  const ergebnis = await db.query<ErfassungZeile>(
    `SELECT e.id::text AS id, e.werte, e.erfasst_von, u.name, u.geloescht_am IS NOT NULL AS geloescht, e.erfasst_am
       FROM cockpit.erfassung e
       LEFT JOIN cockpit."user" u ON u.id = e.erfasst_von
      WHERE e.modul_kennung = $1 AND e.uebernommen_am IS NULL AND e.geloescht_am IS NULL AND ($2::text IS NULL OR e.erfasst_von = $2)
      ORDER BY e.id
      LIMIT ${String(ERFASSUNGEN_HOECHSTENS)}`,
    [modul, von ?? null],
  );
  return ergebnis.rows.map((zeile) => ({ id: zeile.id, werte: zeile.werte, vonId: zeile.erfasst_von, von: kontoAnzeigename(zeile.name, zeile.geloescht), am: zeile.erfasst_am }));
}

/** Legt eine Erfassung an, mit ihrem Eintrag `erfassung_angelegt` in einer Transaktion. Liefert die Nummer. */
export async function erfassungAnlegen(pool: pg.Pool, modul: string, werte: Readonly<Record<string, string>>, konto: string): Promise<string> {
  const id = await inTransaktion(pool, async (client) => {
    const zeile = await client.query<{ id: string }>(`INSERT INTO cockpit.erfassung (modul_kennung, werte, erfasst_von) VALUES ($1, $2::jsonb, $3) RETURNING id::text AS id`, [
      modul,
      JSON.stringify(werte),
      konto,
    ]);
    const id = zeile.rows[0]?.id ?? '';
    await protokollSchreiben(client, { art: 'erfassung_angelegt', akteur: konto, einzelheiten: { erfassung_id: Number(id) } });
    return id;
  });
  return id ?? '';
}

/** Warum eine Quittung nicht ging: unbekannt (auch fremdes Modul), schon übernommen oder verworfen. */
export type QuittungErgebnis = 'ok' | 'unbekannt' | 'schon_uebernommen' | 'verworfen';

export interface Quittung {
  readonly modul: string;
  readonly id: string;
  readonly vorgangId: string;
  /** Wer quittiert: die Kennung des Zugangs (`api_token_<n>`). */
  readonly akteur: string;
}

/**
 * Der Agent quittiert die Übernahme mit seiner Vorgangs-ID. Genau einmal: das bedingte UPDATE (`uebernommen_am IS NULL`)
 * lässt von zwei gleichzeitigen Quittungen nur eine gelingen (die zweite wartet auf die Zeilensperre und findet die
 * Bedingung dann nicht mehr erfüllt).
 */
export async function erfassungUebernehmen(pool: pg.Pool, quittung: Quittung): Promise<QuittungErgebnis> {
  const ergebnis = await inTransaktion(pool, async (client) => {
    const geaendert = await client.query(
      `UPDATE cockpit.erfassung SET uebernommen_am = now(), vorgang_id = $3
        WHERE id = $1::bigint AND modul_kennung = $2 AND uebernommen_am IS NULL AND geloescht_am IS NULL`,
      [quittung.id, quittung.modul, quittung.vorgangId],
    );
    if (geaendert.rowCount === 1) {
      await protokollSchreiben(client, { art: 'erfassung_uebernommen', akteur: quittung.akteur, einzelheiten: { erfassung_id: Number(quittung.id) } });
      return 'ok';
    }
    return zustandNachFehlschlag(client, quittung.modul, quittung.id);
  });
  return ergebnis ?? 'unbekannt';
}

async function zustandNachFehlschlag(db: Abfrager, modul: string, id: string): Promise<Exclude<QuittungErgebnis, 'ok'>> {
  const zeile = (
    await db.query<{ uebernommen: boolean; verworfen: boolean }>(
      'SELECT uebernommen_am IS NOT NULL AS uebernommen, geloescht_am IS NOT NULL AS verworfen FROM cockpit.erfassung WHERE id = $1::bigint AND modul_kennung = $2',
      [id, modul],
    )
  ).rows[0];
  if (zeile === undefined) {
    return 'unbekannt';
  }
  return zeile.uebernommen ? 'schon_uebernommen' : 'verworfen';
}

/**
 * Ein Betriebs-Admin verwirft eine offene Erfassung (markieren, nie löschen) — mit dem Eintrag `erfassung_verworfen` in
 * derselben Transaktion. `false`, wenn es keine offene Erfassung dieser Nummer in diesem Modul gibt.
 */
export async function erfassungVerwerfen(pool: pg.Pool, modul: string, id: string, konto: string): Promise<boolean> {
  const verworfen = await inTransaktion(pool, async (client) => {
    const geaendert = await client.query(
      `UPDATE cockpit.erfassung SET geloescht_am = now(), geloescht_von = $3
        WHERE id = $1::bigint AND modul_kennung = $2 AND uebernommen_am IS NULL AND geloescht_am IS NULL`,
      [id, modul, konto],
    );
    if (geaendert.rowCount !== 1) {
      return false;
    }
    await protokollSchreiben(client, { art: 'erfassung_verworfen', akteur: konto, einzelheiten: { erfassung_id: Number(id) } });
    return true;
  });
  return verworfen === true;
}
