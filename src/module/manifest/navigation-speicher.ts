/**
 * Die Einstellungen der Navigation (COPI-259, Migration 0062): nur anhängen, je `kennung` bzw. `modul` gilt die jüngste
 * Zeile. Wer hier schreibt, prüft vorher das Recht (`erscheinungsbild_aendern`, E4); der Speicher prüft nur die Form
 * (die Datenbank ebenfalls, per CHECK).
 */
import type { Abfrager } from '../../auth/protokoll.js';
import type { NavEinstellungen, NavGruppeEinstellung } from './navigation-gruppen.js';

interface GruppeZeile {
  kennung: string;
  name: string | null;
  reihenfolge: number;
  standard_offen: boolean;
}

interface ZuordnungZeile {
  modul: string;
  gruppe: string;
}

export async function navEinstellungenLesen(db: Abfrager): Promise<NavEinstellungen> {
  const [gruppen, zuordnung] = await Promise.all([
    db.query<GruppeZeile>(
      `SELECT DISTINCT ON (kennung) kennung, name, reihenfolge, standard_offen FROM cockpit.nav_gruppe ORDER BY kennung, id DESC`,
    ),
    db.query<ZuordnungZeile>(`SELECT DISTINCT ON (modul) modul, gruppe FROM cockpit.nav_modul_gruppe ORDER BY modul, id DESC`),
  ]);
  return {
    gruppen: gruppen.rows.map((zeile): NavGruppeEinstellung => ({ kennung: zeile.kennung, name: zeile.name ?? undefined, reihenfolge: zeile.reihenfolge, standardOffen: zeile.standard_offen })),
    zuordnung: new Map(zuordnung.rows.map((zeile) => [zeile.modul, zeile.gruppe])),
  };
}

export interface NavGruppeEingabe {
  readonly kennung: string;
  /** `undefined`: der Name aus dem Manifest gilt wieder. */
  readonly name?: string;
  readonly reihenfolge: number;
  readonly standardOffen: boolean;
  readonly von: string;
}

export async function navGruppeSetzen(db: Abfrager, eingabe: NavGruppeEingabe): Promise<void> {
  await db.query(
    `INSERT INTO cockpit.nav_gruppe (kennung, name, reihenfolge, standard_offen, gesetzt_von) VALUES ($1, $2, $3, $4, $5)`,
    [eingabe.kennung, eingabe.name ?? null, eingabe.reihenfolge, eingabe.standardOffen, eingabe.von],
  );
}

export interface NavModulGruppeEingabe {
  readonly modul: string;
  readonly gruppe: string;
  readonly von: string;
}

export async function navModulGruppeSetzen(db: Abfrager, eingabe: NavModulGruppeEingabe): Promise<void> {
  await db.query(`INSERT INTO cockpit.nav_modul_gruppe (modul, gruppe, gesetzt_von) VALUES ($1, $2, $3)`, [eingabe.modul, eingabe.gruppe, eingabe.von]);
}
