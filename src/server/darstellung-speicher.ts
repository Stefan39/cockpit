/**
 * Hell, Dunkel oder System je Instanz und Nutzer (COPI-259, Migration 0064): nur anhängen, je Instanz bzw. Nutzer gilt die
 * jüngste Zeile. Wer hier schreibt, prüft vorher Anmeldung bzw. das Recht `erscheinungsbild_aendern`; der Speicher prüft nur
 * die Form (die Datenbank ebenfalls, per CHECK).
 *
 * Vorrang: die eigene Wahl des Nutzers, dann der Standard der Instanz, dann das Cookie des Browsers (für Seiten ohne
 * Anmeldung und als Rest aus der Zeit vor 0064), dann das Gerät. „system" ist eine Wahl, keine Lücke: sie folgt dem Gerät
 * und schlägt den Standard der Instanz.
 */
import type { Abfrager } from '../auth/protokoll.js';
import type { Darstellung } from './darstellung.js';

export const MODI = ['hell', 'dunkel', 'system'] as const;

export type Modus = (typeof MODI)[number];

export function istModus(wert: unknown): wert is Modus {
  return typeof wert === 'string' && (MODI as readonly string[]).includes(wert);
}

/**
 * Was ein Konto wählen kann: dazu „Wie Standard“ (Punkt 81, Migration 0071) — die eigene Wahl zurückgenommen, es gilt der
 * Standard der Instanz. Die Instanz selbst kennt nur `Modus`.
 */
export type KontoModus = Modus | 'instanz';

export function istKontoModus(wert: unknown): wert is KontoModus {
  return wert === 'instanz' || istModus(wert);
}

/** Eine feste Wahl wird `data-theme`; `system` und keine Wahl ergeben `undefined`: die Seite folgt dem Gerät. */
function fest(modus: Modus | undefined): Darstellung | undefined {
  return modus === 'hell' || modus === 'dunkel' ? modus : undefined;
}

export function darstellungWaehlen(konto: KontoModus | undefined, instanz: Modus | undefined, cookie: Darstellung | undefined): Darstellung | undefined {
  if (konto !== undefined && konto !== 'instanz') {
    return fest(konto);
  }
  if (instanz !== undefined) {
    return fest(instanz);
  }
  return cookie;
}

export interface DarstellungGelesen {
  readonly konto: KontoModus | undefined;
  readonly instanz: Modus | undefined;
}

interface ModusZeile {
  modus: string;
}

const alsModus = (zeilen: readonly ModusZeile[]): Modus | undefined => {
  const modus = zeilen[0]?.modus;
  return istModus(modus) ? modus : undefined;
};

const alsKontoModus = (zeilen: readonly ModusZeile[]): KontoModus | undefined => {
  const modus = zeilen[0]?.modus;
  return istKontoModus(modus) ? modus : undefined;
};

export async function darstellungLesen(db: Abfrager, benutzerId: string | undefined): Promise<DarstellungGelesen> {
  const [konto, instanz] = await Promise.all([
    benutzerId === undefined
      ? undefined
      : db.query<ModusZeile>('SELECT modus FROM cockpit.konto_darstellung WHERE benutzer_id = $1 ORDER BY id DESC LIMIT 1', [benutzerId]),
    db.query<ModusZeile>('SELECT modus FROM cockpit.darstellung_standard ORDER BY id DESC LIMIT 1'),
  ]);
  return { konto: konto === undefined ? undefined : alsKontoModus(konto.rows), instanz: alsModus(instanz.rows) };
}

export async function kontoDarstellungSetzen(db: Abfrager, benutzerId: string, modus: KontoModus): Promise<void> {
  await db.query('INSERT INTO cockpit.konto_darstellung (benutzer_id, modus) VALUES ($1, $2)', [benutzerId, modus]);
}

export async function instanzDarstellungSetzen(db: Abfrager, modus: Modus, von: string): Promise<void> {
  await db.query('INSERT INTO cockpit.darstellung_standard (modus, gesetzt_von) VALUES ($1, $2)', [modus, von]);
}
