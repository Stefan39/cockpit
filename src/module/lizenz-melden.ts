/**
 * `kern.modul-miete` (COPI-261, G7), im Minutentakt des Cockpits: je Modul zur Miete einmal, wenn ein Ende eingetragen ist, einmal
 * sieben Tage vor dem Ruhen und einmal beim Ruhen. Was gemeldet ist, steht in `cockpit.modul_lizenz_meldung`; Vermerk und
 * Ereignis gelten in einer Transaktion zusammen oder gar nicht.
 */
import { inTransaktion } from '../datenbank/transaktion.js';
import { kernEreignisSpeichern, zustellungStarten, type MeldeUmgebung } from '../ereignisse/melden.js';
import { MELDUNG_VORHER_TAGE, ruhtAm } from './lizenz.js';
import { aktiveModuleNachsichtig, type AktivesModul } from './modul-speicher.js';
import { modulRuht, modulVorrang } from './sichtbarkeit.js';

interface Stufe {
  readonly stand: 'endet' | 'bald' | 'ruht';
  /** Der letzte bezahlte Tag bzw. der Tag des Ruhens. */
  readonly am: string;
}

/**
 * Was nicht mehr gilt (zurückgenommene Kündigung, Verlängerung), wird abgelegt: Kehrt dasselbe Datum wieder, meldet es neu.
 * Gelöscht wird nichts; die Stufe bekommt einen Zusatz.
 */
async function ablegen(umgebung: MeldeUmgebung, kennung: string, geltende: readonly Stufe[]): Promise<void> {
  await umgebung.pool.query(
    `UPDATE cockpit.modul_lizenz_meldung SET stufe = stufe || '#' || (extract(epoch FROM clock_timestamp()) * 1000)::bigint
      WHERE modul_kennung = $1 AND strpos(stufe, '#') = 0 AND NOT (stufe = ANY ($2))`,
    [kennung, geltende.map(schluessel)],
  );
}

const schluessel = ({ stand, am }: Stufe): string => `${stand}:${am}`;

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

async function melden(umgebung: MeldeUmgebung, kennung: string, stufe: Stufe): Promise<number | undefined> {
  const { stand, am } = stufe;
  return inTransaktion(umgebung.pool, async (client) => {
    const neu = await client.query('INSERT INTO cockpit.modul_lizenz_meldung (modul_kennung, stufe) VALUES ($1, $2) ON CONFLICT DO NOTHING', [kennung, schluessel(stufe)]);
    if (neu.rowCount !== 1) {
      return undefined;
    }
    return kernEreignisSpeichern(client, umgebung, { schluessel: 'kern.modul-miete', daten: { modul: kennung.slice(0, 40), stand, am } });
  });
}

/** Jeder Schritt für sich: ein gescheiterter hält die übrigen nicht auf und kommt im nächsten Takt wieder. */
async function versuchen(umgebung: MeldeUmgebung, kennung: string, schritt: () => Promise<void>): Promise<void> {
  try {
    await schritt();
  } catch (fehler) {
    // Ohne die Meldung: sie könnte Daten enthalten.
    const angaben = { modul: kennung, grund: fehler instanceof Error ? fehler.name : 'unbekannt' };
    umgebung.log.error(angaben, 'Modulmiete: Meldung fehlgeschlagen');
  }
}

export async function modulMieteMelden(umgebung: MeldeUmgebung): Promise<void> {
  const { module } = await aktiveModuleNachsichtig(umgebung.pool);
  for (const modul of module) {
    // Während des Vorrangs ist der Stand womöglich alt: nichts melden, nichts ablegen.
    if (modul.lizenz === undefined || modulVorrang(modul, umgebung.jetzt)) {
      continue;
    }
    const geltende = stufen(modul, umgebung.jetzt);
    await versuchen(umgebung, modul.kennung, () => ablegen(umgebung, modul.kennung, geltende));
    for (const stufe of geltende) {
      await versuchen(umgebung, modul.kennung, async () => {
        const id = await melden(umgebung, modul.kennung, stufe);
        if (id !== undefined) {
          zustellungStarten(umgebung, id);
        }
      });
    }
  }
}
