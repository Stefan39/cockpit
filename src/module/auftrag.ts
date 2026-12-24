/**
 * Aufträge zwischen Modulen (COPI-260, Migration 0081): Ein Mensch beauftragt an einer Zeile des einen Moduls die Fähigkeit eines
 * anderen (`auftraege` im Block, `bietet` im Manifest), etwa „Ticket erzeugen" an einer geplanten Idee. Der Agent des Zielmoduls
 * holt den Auftrag ab, nimmt ihn an, arbeitet und meldet Schlüssel und Link (`intern/auftraege.ts`). Das Cockpit schreibt dafür
 * nie in eine Fachtabelle (ADR) — alles steht in `cockpit.auftrag`.
 *
 * **Der Weg.** offen → angenommen → erledigt, oder offen → zurückgezogen (`geloescht_am`/`geloescht_von`). Je Zeile und Kennung gibt
 * es höchstens einen lebenden Auftrag, auch nach der Erledigung; erst ein zurückgezogener macht Platz. Die Datenbank hält beides
 * auch gegen Hand-SQL.
 *
 * **Gleichzeitig.** Zwei Klicks entscheidet der eindeutige Index: der zweite wartet und legt nichts an. Jeder Übergang sperrt
 * zuerst die Zeile und liest dann ihren Stand (`auftragSperren`): von Zurückziehen und Annehmen gelingt genau eines, das andere
 * erfährt, warum es nicht ging.
 *
 * **Der Inhalt steht fest.** Titel, Beschreibung und die erlaubten Domains gelten, wie sie beim Klick waren. Gegen diese Domains wird
 * der Link des Ergebnisses geprüft, mit derselben Regel wie das Spaltenformat `link` (`modulLink`).
 */
import type pg from 'pg';
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { inTransaktion } from '../datenbank/transaktion.js';
import { langtextBereinigen, modulLink } from './ansicht.js';
import type { AufgeloesterAuftrag, ModulAuftrag } from './block.js';
import type { ModulZeileRoh } from './liste-detail.js';
import type { AktivesModul } from './modul-speicher.js';
import { kontoAnzeigename } from './vorgang-sperre.js';

/** Höchstzahl Zeichen im Inhalt eines Auftrags; ein längerer Text der View wird gekürzt. */
export const AUFTRAG_TITEL_HOECHSTENS = 200;
export const AUFTRAG_BESCHREIBUNG_HOECHSTENS = 10_000;

/** Höchstzahl Zeichen im Schlüssel des Ergebnisses, etwa „ABC-123". */
export const AUFTRAG_SCHLUESSEL_HOECHSTENS = 60;

/** So viele Zeichen lang darf der gespeicherte Link sein — wie `modulLink`, sonst zeigte die Seite ihn nicht. */
const ERGEBNIS_URL_HOECHSTENS = 2000;

/** Höchstens so viele Aufträge liefert die Agenten-API je Abfrage: unerledigte (älteste zuerst) und erledigte (jüngste zuerst). */
const UNERLEDIGTE_HOECHSTENS = 200;
const ERLEDIGTE_HOECHSTENS = 500;

/** Die Nummer eines Auftrags in Formular und API: eine positive ganze Zahl. */
export const AUFTRAG_NUMMER = /^[1-9][0-9]{0,15}$/;

/** Was der Agent des Zielmoduls bekommt. */
export interface AuftragInhalt {
  readonly titel: string;
  readonly beschreibung: string | null;
}

/** Höchstens `zeichen` Zeichen, gezählt wie in Postgres (ein Emoji ist eines und wird nie zerteilt). */
function kuerzen(text: string, zeichen: number): string {
  return text.length <= zeichen ? text : [...text].slice(0, zeichen).join('');
}

/** Der Inhalt aus den Werten der View: ohne unsichtbare Zeichen, der Titel einzeilig. `undefined` ohne Titel: dann gibt es nichts zu beauftragen. */
export function auftragInhalt(titel: unknown, beschreibung: unknown): AuftragInhalt | undefined {
  const text = (wert: unknown): string => (typeof wert === 'string' ? langtextBereinigen(wert).trim() : '');
  const einzeilig = text(titel).replace(/\s+/g, ' ');
  if (einzeilig === '') {
    return undefined;
  }
  return { titel: kuerzen(einzeilig, AUFTRAG_TITEL_HOECHSTENS), beschreibung: kuerzen(text(beschreibung), AUFTRAG_BESCHREIBUNG_HOECHSTENS) || null };
}

/** Der Inhalt, den ein Auftrag an dieser Zeile hätte — `undefined`, wenn sie nicht zu `wenn` passt oder keinen Titel hat. */
export function auftragAusZeile(auftrag: ModulAuftrag, zeile: ModulZeileRoh): AuftragInhalt | undefined {
  const wert = zeile.werte[auftrag.wenn.spalte];
  if (typeof wert !== 'string' || !auftrag.wenn.werte.includes(wert)) {
    return undefined;
  }
  return auftragInhalt(zeile.werte[auftrag.titel], auftrag.beschreibung === undefined ? null : zeile.werte[auftrag.beschreibung]);
}

/** Zielmodul und Fähigkeit aus `an`. */
function auftragZiel(auftrag: Pick<ModulAuftrag, 'an'>): { readonly modul: string; readonly faehigkeit: string } {
  const [modul = '', faehigkeit = ''] = auftrag.an.split('.');
  return { modul, faehigkeit };
}

/** Ob das Zielmodul unter den aktiven Modulen ist und die Fähigkeit in seinem Manifest anbietet. */
export function zielBietet(auftrag: Pick<ModulAuftrag, 'an'>, aktive: readonly AktivesModul[]): boolean {
  const ziel = auftragZiel(auftrag);
  return aktive.find((modul) => modul.kennung === ziel.modul)?.manifest?.bietet?.some((angebot) => angebot.kennung === ziel.faehigkeit) === true;
}

/** `zielBietet`, und es gibt Domains für das Ergebnis: ohne sie (`domains_aus` ohne Wert) ließe sich der Auftrag nie erledigen. */
export function auftragMoeglich(auftrag: Pick<AufgeloesterAuftrag, 'an' | 'domains'>, aktive: readonly AktivesModul[]): boolean {
  return auftrag.domains.length > 0 && zielBietet(auftrag, aktive);
}

/** Die Zeile, an der beauftragt wird. */
export interface AuftragStelle {
  readonly modul: string;
  readonly vorgangId: string;
}

/** Ein lebender Auftrag, wie die Detailseite ihn braucht. */
export interface LebenderAuftrag {
  readonly id: string;
  readonly kennung: string;
  readonly von: string;
  readonly am: Date;
  readonly angenommen: boolean;
  /** Der Link fehlt, wenn die gespeicherte Adresse nicht (mehr) erlaubt ist. */
  readonly ergebnis: { readonly schluessel: string; readonly href: string | undefined } | undefined;
}

/** Die nicht zurückgezogenen Aufträge einer Zeile, je Kennung höchstens einer. */
export async function lebendeAuftraege(db: Abfrager, stelle: AuftragStelle): Promise<ReadonlyMap<string, LebenderAuftrag>> {
  const ergebnis = await db.query<{
    id: string;
    kennung: string;
    name: string | null;
    geloescht: boolean;
    beauftragt_am: Date;
    angenommen: boolean;
    domains: string[];
    ergebnis_schluessel: string | null;
    ergebnis_url: string | null;
  }>(
    `SELECT a.id::text AS id, a.kennung, u.name, u.geloescht_am IS NOT NULL AS geloescht, a.beauftragt_am,
            a.angenommen_am IS NOT NULL AS angenommen, a.domains, a.ergebnis_schluessel, a.ergebnis_url
       FROM cockpit.auftrag a
       LEFT JOIN cockpit."user" u ON u.id = a.beauftragt_von
      WHERE a.von_modul = $1 AND a.vorgang_id = $2 AND a.geloescht_am IS NULL`,
    [stelle.modul, stelle.vorgangId],
  );
  return new Map(
    ergebnis.rows.map((zeile) => [
      zeile.kennung,
      {
        id: zeile.id,
        kennung: zeile.kennung,
        von: kontoAnzeigename(zeile.name, zeile.geloescht),
        am: zeile.beauftragt_am,
        angenommen: zeile.angenommen,
        ergebnis: zeile.ergebnis_schluessel === null ? undefined : { schluessel: zeile.ergebnis_schluessel, href: modulLink(zeile.ergebnis_url, zeile.domains)?.href },
      },
    ]),
  );
}

/**
 * Legt einen Auftrag an, mit dem Eintrag `auftrag_angelegt` in derselben Transaktion. `false`, wenn es an dieser Zeile schon einen
 * lebenden Auftrag dieser Kennung gibt — auch wenn ihn jemand im selben Augenblick anlegt.
 */
export async function auftragAnlegen(pool: pg.Pool, stelle: AuftragStelle, auftrag: AufgeloesterAuftrag, inhalt: AuftragInhalt, konto: string): Promise<boolean> {
  const ziel = auftragZiel(auftrag);
  const angelegt = await inTransaktion(pool, async (client) => {
    const zeile = await client.query<{ id: string }>(
      `INSERT INTO cockpit.auftrag (von_modul, vorgang_id, kennung, an_modul, faehigkeit, inhalt, domains, beauftragt_von)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], $8)
       ON CONFLICT (von_modul, vorgang_id, kennung) WHERE geloescht_am IS NULL DO NOTHING
       RETURNING id::text AS id`,
      [stelle.modul, stelle.vorgangId, auftrag.kennung, ziel.modul, ziel.faehigkeit, JSON.stringify(inhalt), auftrag.domains, konto],
    );
    const id = zeile.rows[0]?.id;
    if (id === undefined) {
      return undefined;
    }
    await protokollSchreiben(client, { art: 'auftrag_angelegt', akteur: konto, einzelheiten: { auftrag_id: Number(id) } });
    return true;
  });
  return angelegt === true;
}

type Stand = 'offen' | 'angenommen' | 'schon_erledigt' | 'zurueckgezogen';

interface GesperrterAuftrag {
  readonly von_modul: string;
  readonly vorgang_id: string;
  readonly kennung: string;
  readonly domains: readonly string[];
  readonly stand: Stand;
}

/** Sperrt die Zeile eines Auftrags bis zum Ende der Transaktion und liest dann ihren Stand (siehe Kopf, „Gleichzeitig"). Mit `anModul` nur, wenn er an dieses Modul geht. */
async function auftragSperren(client: pg.PoolClient, id: string, anModul?: string): Promise<GesperrterAuftrag | undefined> {
  const ergebnis = await client.query<GesperrterAuftrag>(
    `SELECT von_modul, vorgang_id, kennung, domains,
            CASE WHEN geloescht_am IS NOT NULL THEN 'zurueckgezogen' WHEN erledigt_am IS NOT NULL THEN 'schon_erledigt'
                 WHEN angenommen_am IS NOT NULL THEN 'angenommen' ELSE 'offen' END AS stand
       FROM cockpit.auftrag WHERE id = $1::bigint AND ($2::text IS NULL OR an_modul = $2) FOR UPDATE`,
    [id, anModul ?? null],
  );
  return ergebnis.rows[0];
}

/**
 * Ein Mensch zieht einen offenen Auftrag zurück (markieren, nie löschen). `false`, wenn der Auftrag dieser Nummer an dieser Zeile
 * nicht mehr offen ist: angenommen, erledigt oder schon zurückgezogen.
 */
export async function auftragZurueckziehen(pool: pg.Pool, stelle: AuftragStelle, kennung: string, id: string, konto: string): Promise<boolean> {
  const zurueck = await inTransaktion(pool, async (client) => {
    const auftrag = await auftragSperren(client, id);
    if (auftrag?.stand !== 'offen' || auftrag.von_modul !== stelle.modul || auftrag.vorgang_id !== stelle.vorgangId || auftrag.kennung !== kennung) {
      return undefined;
    }
    await client.query('UPDATE cockpit.auftrag SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1::bigint', [id, konto]);
    await protokollSchreiben(client, { art: 'auftrag_zurueckgezogen', akteur: konto, einzelheiten: { auftrag_id: Number(id) } });
    return true;
  });
  return zurueck === true;
}

/** Eine Meldung des Agenten zu einem Auftrag an sein Modul. */
export interface AuftragMeldung {
  readonly modul: string;
  readonly id: string;
  /** Wer meldet: die Kennung des Zugangs (`api_token_<n>`). */
  readonly akteur: string;
}

/** Warum eine Meldung nicht ging; `unbekannt` auch bei einem Auftrag an ein anderes Modul. */
export type AuftragAblehnung = 'unbekannt' | 'zurueckgezogen' | 'schon_erledigt';

/**
 * Der Agent nimmt an. Wiederholbar, solange der Auftrag nicht erledigt ist: nach einem Abbruch läuft derselbe Agent erneut. Nur der
 * erste Übergang ändert etwas und steht im Protokoll.
 */
export async function auftragAnnehmen(pool: pg.Pool, meldung: AuftragMeldung): Promise<'ok' | AuftragAblehnung> {
  const ergebnis = await inTransaktion(pool, async (client): Promise<'ok' | AuftragAblehnung> => {
    const auftrag = await auftragSperren(client, meldung.id, meldung.modul);
    if (auftrag === undefined) {
      return 'unbekannt';
    }
    if (auftrag.stand === 'zurueckgezogen' || auftrag.stand === 'schon_erledigt') {
      return auftrag.stand;
    }
    if (auftrag.stand === 'offen') {
      await client.query('UPDATE cockpit.auftrag SET angenommen_am = now() WHERE id = $1::bigint', [meldung.id]);
      await protokollSchreiben(client, { art: 'auftrag_angenommen', akteur: meldung.akteur, einzelheiten: { auftrag_id: Number(meldung.id) } });
    }
    return 'ok';
  });
  return ergebnis ?? 'unbekannt';
}

export type ErledigtErgebnis = { readonly ok: true; readonly url: string } | { readonly ok: false; readonly grund: AuftragAblehnung | 'nicht_angenommen' | 'url_nicht_erlaubt' };

/**
 * Der Agent meldet das Ergebnis, genau einmal und nur nach dem Annehmen. Der Link muss zu den Domains passen, die beim Klick galten;
 * gespeichert wird er in der Form, die `modulLink` geprüft hat.
 */
export async function auftragErledigen(pool: pg.Pool, meldung: AuftragMeldung & { readonly schluessel: string; readonly url: string }): Promise<ErledigtErgebnis> {
  const ergebnis = await inTransaktion(pool, async (client): Promise<ErledigtErgebnis> => {
    const auftrag = await auftragSperren(client, meldung.id, meldung.modul);
    if (auftrag === undefined) {
      return { ok: false, grund: 'unbekannt' };
    }
    if (auftrag.stand !== 'angenommen') {
      return { ok: false, grund: auftrag.stand === 'offen' ? 'nicht_angenommen' : auftrag.stand };
    }
    const url = modulLink(meldung.url, auftrag.domains)?.href;
    // Umlaute werden beim Prüfen kodiert: die geprüfte Form kann länger sein als die gemeldete.
    if (url === undefined || url.length > ERGEBNIS_URL_HOECHSTENS) {
      return { ok: false, grund: 'url_nicht_erlaubt' };
    }
    await client.query('UPDATE cockpit.auftrag SET erledigt_am = now(), ergebnis_schluessel = $2, ergebnis_url = $3 WHERE id = $1::bigint', [meldung.id, meldung.schluessel, url]);
    await protokollSchreiben(client, { art: 'auftrag_erledigt', akteur: meldung.akteur, einzelheiten: { auftrag_id: Number(meldung.id) } });
    return { ok: true, url };
  });
  return ergebnis ?? { ok: false, grund: 'unbekannt' };
}

/** Ein unerledigter Auftrag, wie ihn der Agent des Zielmoduls abholt. */
export interface UnerledigterAuftrag {
  readonly id: string;
  readonly vonModul: string;
  readonly vorgangId: string;
  readonly faehigkeit: string;
  readonly inhalt: AuftragInhalt;
  readonly von: string;
  readonly am: Date;
  readonly angenommen: boolean;
}

/** Die offenen und angenommenen Aufträge an ein Modul, älteste zuerst. */
export async function unerledigteAuftraegeAn(db: Abfrager, modul: string): Promise<UnerledigterAuftrag[]> {
  const ergebnis = await db.query<{
    id: string;
    von_modul: string;
    vorgang_id: string;
    faehigkeit: string;
    inhalt: AuftragInhalt;
    name: string | null;
    geloescht: boolean;
    beauftragt_am: Date;
    angenommen: boolean;
  }>(
    `SELECT a.id::text AS id, a.von_modul, a.vorgang_id, a.faehigkeit, a.inhalt, u.name, u.geloescht_am IS NOT NULL AS geloescht,
            a.beauftragt_am, a.angenommen_am IS NOT NULL AS angenommen
       FROM cockpit.auftrag a
       LEFT JOIN cockpit."user" u ON u.id = a.beauftragt_von
      WHERE a.an_modul = $1 AND a.erledigt_am IS NULL AND a.geloescht_am IS NULL
      ORDER BY a.id
      LIMIT ${String(UNERLEDIGTE_HOECHSTENS)}`,
    [modul],
  );
  return ergebnis.rows.map((zeile) => ({
    id: zeile.id,
    vonModul: zeile.von_modul,
    vorgangId: zeile.vorgang_id,
    faehigkeit: zeile.faehigkeit,
    inhalt: { titel: zeile.inhalt.titel, beschreibung: zeile.inhalt.beschreibung },
    von: kontoAnzeigename(zeile.name, zeile.geloescht),
    am: zeile.beauftragt_am,
    angenommen: zeile.angenommen,
  }));
}

/** Ein erledigter Auftrag, wie ihn der Agent des beauftragenden Moduls liest. */
export interface ErledigterAuftrag {
  readonly id: string;
  readonly vorgangId: string;
  readonly faehigkeit: string;
  readonly schluessel: string;
  readonly url: string;
  readonly erledigtAm: Date;
}

/** Die erledigten Aufträge eines beauftragenden Moduls, jüngste zuerst. */
export async function erledigteAuftraegeVon(db: Abfrager, modul: string): Promise<ErledigterAuftrag[]> {
  const ergebnis = await db.query<ErledigterAuftrag>(
    `SELECT id::text AS id, vorgang_id AS "vorgangId", faehigkeit, ergebnis_schluessel AS schluessel, ergebnis_url AS url, erledigt_am AS "erledigtAm"
       FROM cockpit.auftrag
      WHERE von_modul = $1 AND erledigt_am IS NOT NULL
      ORDER BY erledigt_am DESC, id DESC
      LIMIT ${String(ERLEDIGTE_HOECHSTENS)}`,
    [modul],
  );
  return ergebnis.rows;
}
