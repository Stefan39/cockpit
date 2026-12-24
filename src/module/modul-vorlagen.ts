/**
 * Die Vorlagen der Agenten eines installierten Pakets (COPI-261, `cockpit.modul_vorlage`), je Inhaltssumme und Pfad, unveränderlich.
 *
 * Sie sind reine Downloads (H8): das Cockpit wertet sie nicht aus und zeigt ihren Inhalt nicht an. Der Installer legt nur ab, was das
 * Manifest nennt; Module von vor Cockpit 2.10 haben keine, bis das nächste Update sie mitbringt (S3).
 */
import type { Abfrager } from '../auth/protokoll.js';

/** Ein Pfad aus dem Manifest, wie die Datei im Archiv heißt: ohne `./` und doppelte Schrägstriche. */
export function paketPfad(angabe: string): string {
  return angabe.split('/').filter((teil) => teil !== '' && teil !== '.').join('/');
}

/** Alle Vorlagen des Moduls, jede Datei einmal, in der Reihenfolge des Manifests. */
export function genannteVorlagen(agenten: readonly { readonly vorlagen?: readonly string[] | undefined }[]): string[] {
  return [...new Set(agenten.flatMap((agent) => (agent.vorlagen ?? []).map(paketPfad)))];
}

export async function vorlagenAblegen(db: Abfrager, inhaltSumme: string, vorlagen: ReadonlyMap<string, string>): Promise<void> {
  for (const [pfad, inhalt] of vorlagen) {
    await db.query('INSERT INTO cockpit.modul_vorlage (inhalt_summe, pfad, inhalt) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [inhaltSumme, pfad, inhalt]);
  }
}

/** Die Pfade der abgelegten Vorlagen. */
export async function vorlagenPfade(db: Abfrager, inhaltSumme: string): Promise<ReadonlySet<string>> {
  const ergebnis = await db.query<{ pfad: string }>('SELECT pfad FROM cockpit.modul_vorlage WHERE inhalt_summe = $1', [inhaltSumme]);
  return new Set(ergebnis.rows.map((zeile) => zeile.pfad));
}

export async function vorlageLesen(db: Abfrager, inhaltSumme: string, pfad: string): Promise<string | undefined> {
  const ergebnis = await db.query<{ inhalt: string }>('SELECT inhalt FROM cockpit.modul_vorlage WHERE inhalt_summe = $1 AND pfad = $2', [inhaltSumme, pfad]);
  return ergebnis.rows[0]?.inhalt;
}
