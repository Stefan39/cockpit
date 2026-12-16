/**
 * Der Zugang eines Kontos ohne Anfrage (COPI-259): Rolle, zweiter Faktor, Rechte aus der Rolle und aus eigenen Rollen und die
 * Module, die diese zusätzlich zeigen — wie der Zugangsleser sie für eine Seite bildet, aber aus der Datenbank allein. Für die
 * Entscheidung, wer ein Ereignis sehen darf (persönliche Wege), beim Auslösen und noch einmal beim Zustellen. Ein Betreuer
 * bekommt keine eigene Rolle; die Admin-Vertretung zählt hier nicht (im Zweifel weniger sehen).
 */
import { betreiberRechte, rechteBerechnen, ROLLE_BETREUER, zugangsZustandLesen, type Zugang } from '../auth/berechtigung.js';
import { kernRechteAus, moduleAus } from '../auth/eigene-rollen.js';
import { kontoRollenLesen } from '../auth/eigene-rollen-speicher.js';
import type { Abfrager } from '../auth/protokoll.js';

export async function kontoZugangLesen(db: Abfrager, benutzerId: string, instanz: boolean, jetzt: Date): Promise<Zugang> {
  const zustand = await zugangsZustandLesen(db, benutzerId, jetzt);
  const betreiberInstanz = betreiberRechte(instanz, zustand);
  const rollen = zustand.rolle === undefined || zustand.rolle === ROLLE_BETREUER || !zustand.zweiterFaktorAktiv ? [] : await kontoRollenLesen(db, benutzerId);
  return {
    angemeldet: true,
    rolle: zustand.rolle,
    ...(zustand.betreuerArt ? { betreuerArt: zustand.betreuerArt } : {}),
    zweiterFaktorAktiv: zustand.zweiterFaktorAktiv,
    benutzerId,
    betreiberInstanz,
    rechte: rechteBerechnen({ rolle: zustand.rolle, zweiterFaktorAktiv: zustand.zweiterFaktorAktiv, betreiberInstanz, zusatz: kernRechteAus(rollen) }),
    eigeneModule: moduleAus(rollen),
  };
}
