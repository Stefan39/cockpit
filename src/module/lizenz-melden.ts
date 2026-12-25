/**
 * `kern.modul-miete` (COPI-261, G7), im Minutentakt des Cockpits: je Modul zur Miete einmal, wenn ein Ende eingetragen ist, einmal
 * sieben Tage vor dem Ruhen und einmal beim Ruhen. Was gemeldet ist, steht in `cockpit.modul_lizenz_meldung`; Vermerk und
 * Ereignis gelten in einer Transaktion zusammen oder gar nicht.
 */
import { inTransaktion } from '../datenbank/transaktion.js';
import { kernEreignisSpeichern, zustellungStarten, type MeldeUmgebung } from '../ereignisse/melden.js';
import { MELDUNG_VORHER_TAGE, ruhtAm } from './lizenz.js';
import { aktiveModuleNachsichtig, type AktivesModul } from './modul-speicher.js';
import { modulRuht } from './sichtbarkeit.js';

interface Stufe {
  readonly stand: 'endet' | 'bald' | 'ruht';
  /** Der letzte bezahlte Tag bzw. der Tag des Ruhens. */
  readonly am: string;
}

/** Was zu diesem Modul heute gilt, ob schon gemeldet oder nicht. */
function stufen(modul: AktivesModul, jetzt: Date): Stufe[] {
  const ruhen = modul.lizenz === undefined ? undefined : ruhtAm(modul.lizenz, jetzt);
  if (ruhen === undefined) {
    return [];
  }
  const ende: Stufe[] = modul.lizenz?.bis === undefined ? [] : [{ stand: 'endet', am: modul.lizenz.bis }];
  if (modulRuht(modul, jetzt)) {
    return [...ende, { stand: 'ruht', am: ruhen.tag }];
  }
  return ruhen.inTagen > 0 && ruhen.inTagen <= MELDUNG_VORHER_TAGE ? [...ende, { stand: 'bald', am: ruhen.tag }] : ende;
}

async function melden(umgebung: MeldeUmgebung, kennung: string, { stand, am }: Stufe): Promise<number | undefined> {
  return inTransaktion(umgebung.pool, async (client) => {
    const neu = await client.query('INSERT INTO cockpit.modul_lizenz_meldung (modul_kennung, stufe) VALUES ($1, $2) ON CONFLICT DO NOTHING', [kennung, `${stand}:${am}`]);
    if (neu.rowCount !== 1) {
      return undefined;
    }
    return kernEreignisSpeichern(client, umgebung, { schluessel: 'kern.modul-miete', daten: { modul: kennung.slice(0, 40), stand, am } });
  });
}

export async function modulMieteMelden(umgebung: MeldeUmgebung): Promise<void> {
  const { module } = await aktiveModuleNachsichtig(umgebung.pool);
  for (const modul of module) {
    for (const stufe of stufen(modul, umgebung.jetzt)) {
      // Je Meldung für sich: eine gescheiterte hält die übrigen nicht auf und kommt im nächsten Takt wieder.
      try {
        const id = await melden(umgebung, modul.kennung, stufe);
        if (id !== undefined) {
          zustellungStarten(umgebung, id);
        }
      } catch (fehler) {
        // Ohne die Meldung: sie könnte Daten enthalten.
        const angaben = { modul: modul.kennung, grund: fehler instanceof Error ? fehler.name : 'unbekannt' };
        umgebung.log.error(angaben, 'Modulmiete: Meldung fehlgeschlagen');
      }
    }
  }
}
