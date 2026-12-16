/**
 * Der Zugang eines Kontos ohne Anfrage (COPI-259): Rolle, zweiter Faktor, Rechte aus der Rolle und aus eigenen Rollen und die
 * Module, die diese zusätzlich zeigen — wie der Zugangsleser sie für eine Seite bildet, aber aus der Datenbank allein. Für die
 * Entscheidung, wer ein Ereignis sehen darf (persönliche Wege), beim Auslösen und noch einmal beim Zustellen. Ein Betreuer
 * bekommt keine eigene Rolle; die Admin-Vertretung zählt hier nicht (im Zweifel weniger sehen). Die Modulrechte (COPI-260) rechnet
 * sie wie die Zugang-Schicht; `stand` reicht ein Aufrufer, der die Registry schon gelesen hat.
 */
import { betreiberRechte, rechteBerechnen, ROLLE_BETREUER, zugangsZustandLesen, type Zugang } from '../auth/berechtigung.js';
import { kernRechteAus, modulRechteBerechnen, moduleAus } from '../auth/eigene-rollen.js';
import { kontoRollenLesen } from '../auth/eigene-rollen-speicher.js';
import type { Abfrager } from '../auth/protokoll.js';
import { registryLesen, type RegistryStand } from '../module/manifest/registry.js';

export async function kontoZugangLesen(db: Abfrager, benutzerId: string, instanz: boolean, jetzt: Date, stand?: RegistryStand): Promise<Zugang> {
  const zustand = await zugangsZustandLesen(db, benutzerId, jetzt);
  const betreiberInstanz = betreiberRechte(instanz, zustand);
  const rollen = zustand.rolle === undefined || zustand.rolle === ROLLE_BETREUER || !zustand.zweiterFaktorAktiv ? [] : await kontoRollenLesen(db, benutzerId);
  const zugang: Zugang = {
    angemeldet: true,
    rolle: zustand.rolle,
    ...(zustand.betreuerArt ? { betreuerArt: zustand.betreuerArt } : {}),
    zweiterFaktorAktiv: zustand.zweiterFaktorAktiv,
    benutzerId,
    betreiberInstanz,
    rechte: rechteBerechnen({ rolle: zustand.rolle, zweiterFaktorAktiv: zustand.zweiterFaktorAktiv, betreiberInstanz, zusatz: kernRechteAus(rollen) }),
    eigeneModule: moduleAus(rollen),
  };
  return { ...zugang, modulRechte: modulRechteBerechnen(zugang, rollen, stand ?? (await registryLesen(db))) };
}
