/**
 * Der Stand der Suche nach neuen Versionen in `cockpit.modul_quelle_stand` (COPI-261, H3, Migration 0083): je Modul eine Zeile. Gesucht
 * wird nur für aktive Module, die als Paket kamen, von GitHub oder der privaten Quelle; ein Stand gilt nur für die Quelle, aus der er stammt. Alle
 * Zeitpunkte setzt und vergleicht die Datenbank.
 *
 * Ein Versuch gilt als gelungen, wenn `geprueft_am` nicht älter ist als `versucht_am`; `versucht_am` steht schon vor der Anfrage, ein
 * Abbruch mitten darin zählt also als Fehlschlag.
 */
import type pg from 'pg';
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { inTransaktion } from '../datenbank/transaktion.js';
import { HERKUNFT_PAKET_MUSTER } from './quelle.js';
import { nochNeuer } from './versionen.js';

/** So lange gilt eine gelungene Prüfung (H1). */
const NACH_ERFOLG = '6 hours';
const NACH_FEHLER = '1 hour';

/** Die aktiven Pakete, mit ihrer Quelle: die Herkunft eines Pakets ist `<host>/<besitzer>/<repo>@<commit>`. */
const PAKETE = `SELECT kennung, paket_version AS version, split_part(herkunft, '@', 1) AS quelle FROM cockpit.modul
                 WHERE aktiv AND paket_version IS NOT NULL AND herkunft ~ '${HERKUNFT_PAKET_MUSTER}'`;

export interface FaelligesModul {
  readonly kennung: string;
  /** Die installierte Version. */
  readonly version: string;
  /** `<host>/<besitzer>/<repo>`. */
  readonly quelle: string;
}

/**
 * Das fällige Modul, dessen letzter Versuch am längsten her ist. Keins, solange ein Antrag oder eine Prüfung offen ist: die gehen
 * vor, auch während sie nach einer Störung ruhen.
 */
export async function faelligesModulLesen(db: Abfrager): Promise<FaelligesModul | undefined> {
  const ergebnis = await db.query<FaelligesModul>(
    `SELECT m.kennung, m.version, m.quelle FROM (${PAKETE}) m
       LEFT JOIN cockpit.modul_quelle_stand s ON s.modul_kennung = m.kennung
      WHERE (s.versucht_am IS NULL
             OR s.quelle IS DISTINCT FROM lower(m.quelle)
             OR s.angefordert_am > s.versucht_am
             OR s.versucht_am <= now() - CASE WHEN s.geprueft_am >= s.versucht_am THEN $1::interval ELSE $2::interval END)
        AND NOT EXISTS (SELECT 1 FROM cockpit.eingriff WHERE art = 'modul-installieren' AND status IN ('freigegeben', 'laeuft'))
        AND NOT EXISTS (SELECT 1 FROM cockpit.modul_pruefung WHERE status = 'offen')
      ORDER BY s.versucht_am NULLS FIRST, m.kennung LIMIT 1`,
    [NACH_ERFOLG, NACH_FEHLER],
  );
  return ergebnis.rows[0];
}

/** Vor der Anfrage. Bei einer anderen Quelle als bisher verfällt, was zur alten gehörte. */
export async function versuchVermerken(db: Abfrager, { kennung, quelle }: FaelligesModul): Promise<void> {
  await db.query(
    `INSERT INTO cockpit.modul_quelle_stand AS s (modul_kennung, quelle, versucht_am) VALUES ($1, lower($2), now())
     ON CONFLICT (modul_kennung) DO UPDATE SET
       quelle = EXCLUDED.quelle,
       versucht_am = EXCLUDED.versucht_am,
       neueste_version = CASE WHEN s.quelle = EXCLUDED.quelle THEN s.neueste_version END,
       geprueft_am = CASE WHEN s.quelle = EXCLUDED.quelle THEN s.geprueft_am END,
       fehler = CASE WHEN s.quelle = EXCLUDED.quelle THEN s.fehler END,
       gemeldete_version = CASE WHEN s.quelle = EXCLUDED.quelle THEN s.gemeldete_version END`,
    [kennung, quelle],
  );
}

/** `neueste` fehlt, wenn es keine neuere Version gibt. */
export async function erfolgVermerken(db: Abfrager, kennung: string, neueste: string | undefined): Promise<void> {
  await db.query('UPDATE cockpit.modul_quelle_stand SET neueste_version = $2, geprueft_am = now(), fehler = NULL WHERE modul_kennung = $1', [kennung, neueste ?? null]);
}

/** Die zuletzt gefundene Version und der Zeitpunkt der letzten gelungenen Prüfung bleiben stehen. */
export async function fehlerVermerken(db: Abfrager, kennung: string, grund: string): Promise<void> {
  await db.query('UPDATE cockpit.modul_quelle_stand SET fehler = $2 WHERE modul_kennung = $1', [kennung, grund]);
}

export interface Ungemeldet {
  readonly kennung: string;
  readonly installiert: string;
  readonly neueste: string;
}

/** Neue Versionen zur heutigen Quelle, die noch nicht gemeldet sind. */
export async function ungemeldeteLesen(db: Abfrager): Promise<Ungemeldet[]> {
  const ergebnis = await db.query<Ungemeldet>(
    `SELECT m.kennung, m.version AS installiert, s.neueste_version AS neueste FROM (${PAKETE}) m
       JOIN cockpit.modul_quelle_stand s ON s.modul_kennung = m.kennung AND s.quelle = lower(m.quelle)
      WHERE s.neueste_version IS NOT NULL AND s.gemeldete_version IS DISTINCT FROM s.neueste_version
      ORDER BY m.kennung`,
  );
  // Inzwischen installiert, aber noch nicht wieder geprüft: kein Update mehr.
  return ergebnis.rows.filter((zeile) => nochNeuer(zeile.neueste, zeile.installiert) !== undefined);
}

/**
 * Nimmt die Meldung für sich: `true` genau einmal je Modul und Version. Ein zweiter Prozess wartet auf die Zeile und bekommt nach dem
 * COMMIT des ersten `false`.
 */
export async function alsGemeldetVermerken(db: Abfrager, { kennung, neueste }: Ungemeldet): Promise<boolean> {
  const ergebnis = await db.query(
    'UPDATE cockpit.modul_quelle_stand SET gemeldete_version = $2 WHERE modul_kennung = $1 AND neueste_version = $2 AND gemeldete_version IS DISTINCT FROM $2',
    [kennung, neueste],
  );
  return ergebnis.rowCount === 1;
}

export interface PaketStand {
  readonly kennung: string;
  readonly installiert: string;
  /** `<host>/<besitzer>/<repo>`. */
  readonly quelle: string;
  /** Die gefundene Version, wenn sie neuer ist als die installierte. */
  readonly neueste: string | undefined;
  /** Die letzte gelungene Prüfung. */
  readonly geprueftAm: Date | undefined;
  readonly fehler: string | undefined;
  /** Ein Antrag auf dieses Modul ist offen: es gibt je Modul nur einen. */
  readonly antragOffen: boolean;
}

/** Je Paket, was die Suche zu seiner heutigen Quelle weiß, nach Kennung. */
export async function paketStaendeLesen(db: Abfrager): Promise<PaketStand[]> {
  const ergebnis = await db.query<{ kennung: string; installiert: string; quelle: string; neueste: string | null; geprueft_am: Date | null; fehler: string | null; antrag_offen: boolean }>(
    `SELECT m.kennung, m.version AS installiert, m.quelle, s.neueste_version AS neueste, s.geprueft_am, s.fehler,
            EXISTS (SELECT 1 FROM cockpit.eingriff e WHERE e.modul_kennung = m.kennung AND e.status IN ('beantragt', 'freigegeben', 'laeuft')) AS antrag_offen
       FROM (${PAKETE}) m
       LEFT JOIN cockpit.modul_quelle_stand s ON s.modul_kennung = m.kennung AND s.quelle = lower(m.quelle)
      ORDER BY m.kennung`,
  );
  return ergebnis.rows.map((zeile) => ({
    kennung: zeile.kennung,
    installiert: zeile.installiert,
    quelle: zeile.quelle,
    neueste: nochNeuer(zeile.neueste, zeile.installiert),
    geprueftAm: zeile.geprueft_am ?? undefined,
    fehler: zeile.fehler ?? undefined,
    antragOffen: zeile.antrag_offen,
  }));
}

/**
 * „Jetzt prüfen": merkt jedes Paket vor, dessen letzter Versuch mindestens eine Minute her ist und das nicht schon vorgemerkt ist; so
 * entsteht je Modul und Minute höchstens eine Abfrage. Nie geprüfte sind ohnehin fällig. Gibt die Zahl der neu vorgemerkten zurück; ist
 * sie größer als 0, steht `konto` damit im Protokoll, in derselben Transaktion.
 */
export async function suchenAnfordern(pool: pg.Pool, konto: string): Promise<number> {
  const vorgemerkt = await inTransaktion(pool, async (client) => {
    const ergebnis = await client.query(
      `UPDATE cockpit.modul_quelle_stand s SET angefordert_am = now() FROM (${PAKETE}) m
        WHERE s.modul_kennung = m.kennung AND s.quelle = lower(m.quelle)
          AND s.versucht_am <= now() - interval '1 minute'
          AND (s.angefordert_am IS NULL OR s.angefordert_am <= s.versucht_am)`,
    );
    const anzahl = ergebnis.rowCount ?? 0;
    if (anzahl > 0) {
      await protokollSchreiben(client, { art: 'modul_pruefung_angefordert', akteur: konto, einzelheiten: { anzahl } });
    }
    return anzahl;
  });
  return vorgemerkt ?? 0;
}
