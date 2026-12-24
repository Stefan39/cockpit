/**
 * Meldet neue Versionen installierter Module als `kern.modul-update` (COPI-261), im Minutentakt des Cockpits: nur das Cockpit weiß, ob
 * Mailversand eingerichtet ist. Gefunden hat sie der Installer (`installer/lauf.ts`); hier wird nichts aus dem Netz geholt. Ereignis
 * und `gemeldete_version` gelten in einer Transaktion zusammen oder gar nicht.
 */
import { inTransaktion } from '../datenbank/transaktion.js';
import { kernEreignisSpeichern, zustellungStarten, type MeldeUmgebung } from '../ereignisse/melden.js';
import { alsGemeldetVermerken, ungemeldeteLesen, type Ungemeldet } from '../installer/quelle-stand-speicher.js';
import { neuesteVersion } from '../installer/versionen.js';

/** Ereignisdaten sind Kennungen: ohne Punkt und höchstens 40 Zeichen. `1.2.0` steht als `1_2_0`. */
function alsKennung(wert: string): string {
  return wert.replaceAll('.', '_').slice(0, 40);
}

async function melden(umgebung: MeldeUmgebung, fund: Ungemeldet): Promise<number | undefined> {
  const daten = { modul: alsKennung(fund.kennung), version: alsKennung(fund.neueste), installiert: alsKennung(fund.installiert) };
  return inTransaktion(umgebung.pool, async (client) => {
    if (!(await alsGemeldetVermerken(client, fund))) {
      return undefined;
    }
    return kernEreignisSpeichern(client, umgebung, { schluessel: 'kern.modul-update', daten });
  });
}

export async function modulUpdatesMelden(umgebung: MeldeUmgebung): Promise<void> {
  for (const fund of await ungemeldeteLesen(umgebung.pool)) {
    // Inzwischen installiert, aber noch nicht wieder geprüft: kein Update mehr.
    if (neuesteVersion([`v${fund.neueste}`], fund.installiert) === undefined) {
      continue;
    }
    const id = await melden(umgebung, fund);
    if (id !== undefined) {
      zustellungStarten(umgebung, id);
    }
  }
}
