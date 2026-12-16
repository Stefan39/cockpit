/**
 * Die erledigten Schritte des Ersteinrichtungs-Assistenten (COPI-259, E10, Migration 0070): nur angehängt, nie gelöscht.
 * Ein Schritt steht höchstens einmal drin (`einrichtung_schritt_einmal`); ein zweites Erledigen ändert nichts.
 */
import type pg from 'pg';
import { ROLLE_BETREUER } from '../auth/berechtigung.js';
import { einrichtungOffen, istSchritt, type Schritt } from './schritte.js';

type Abfrager = Pick<pg.Pool, 'query'>;

export const EINRICHTUNG_PFAD = '/einrichtung';

export type Art = 'erledigt' | 'uebersprungen';

/** Die erledigten und übersprungenen Schritte, mit der Art. */
export async function schritteLesen(db: Abfrager): Promise<ReadonlyMap<Schritt, Art>> {
  const ergebnis = await db.query<{ schritt: string; art: Art }>('SELECT schritt, art FROM cockpit.einrichtung_schritt');
  const karte = new Map<Schritt, Art>();
  for (const zeile of ergebnis.rows) {
    if (istSchritt(zeile.schritt)) {
      karte.set(zeile.schritt, zeile.art);
    }
  }
  return karte;
}

/** Ist die Einrichtung noch offen (fehlt ein Pflichtschritt)? */
export async function einrichtungOffenLesen(db: Abfrager): Promise<boolean> {
  return einrichtungOffen(new Set((await schritteLesen(db)).keys()));
}

/** Hängt einen Schritt an, wenn er noch nicht dasteht. */
export async function schrittErledigen(db: Abfrager, schritt: Schritt, konto: string, art: Art = 'erledigt'): Promise<void> {
  await db.query(
    `INSERT INTO cockpit.einrichtung_schritt (schritt, erledigt_von, weg, art) VALUES ($1, $2, 'assistent', $3) ON CONFLICT (schritt) DO NOTHING`,
    [schritt, konto, art],
  );
}

/** Hat das Konto einen Passkey? */
export async function passkeyVorhanden(db: Abfrager, konto: string): Promise<boolean> {
  return ((await db.query('SELECT 1 FROM cockpit.passkey WHERE benutzer_id = $1 LIMIT 1', [konto])).rowCount ?? 0) > 0;
}

/**
 * Wohin nach dem ersten zweiten Faktor: ein Betreuer mit offener Einrichtung zum Assistenten, alle anderen zur Übersicht.
 * Kein Zwang: der Assistent liegt nicht in den Ausnahmen des Tors, ein Hinweis auf der Übersicht führt wieder hin.
 */
export async function nachFaktorZiel(db: Abfrager, konto: string): Promise<string> {
  const ergebnis = await db.query<{ rolle: string }>('SELECT rolle FROM cockpit."user" WHERE id = $1 AND geloescht_am IS NULL', [konto]);
  return ergebnis.rows[0]?.rolle === ROLLE_BETREUER && (await einrichtungOffenLesen(db)) ? EINRICHTUNG_PFAD : '/';
}
