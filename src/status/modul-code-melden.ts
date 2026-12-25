/**
 * Meldet als `kern.modul-code-gestoert` (COPI-261), wenn dieser Start den Code eines installierten Moduls nicht geladen hat: gescheitert
 * oder abgeschaltet. Je Modul und Grund einmal, bis das Modul wieder geladen hat; ein Neustart mit demselben Grund meldet nichts. Hat der
 * Aufseher nach Abstürzen abgeschaltet, zählt das Laden davor nicht: dann einmal je Stand, auch wenn der Container dazwischen neu startet.
 *
 * Verglichen wird mit der Inhaltssumme des installierten Pakets: Scheitert eine neue Version während ihrer Installation, nimmt der
 * Installer sie zurück und nennt den Grund am Antrag, das ist keine Störung.
 */
import type { Abfrager } from '../auth/protokoll.js';
import { kernEreignisMelden, type MeldeUmgebung } from '../ereignisse/melden.js';
import { AUFSEHER_GRUND, type CodeStart } from '../module/code/meldung-speicher.js';
import { alsKennung } from './modul-update-melden.js';

interface Stoerung {
  readonly id: number;
  readonly kennung: string;
}

async function ungemeldeteStoerungen(db: Abfrager, { id, stand }: CodeStart): Promise<readonly Stoerung[]> {
  const ergebnis = await db.query<Stoerung>(
    `SELECT m.id::float8 AS id, m.kennung
       FROM cockpit.modul_code_meldung m
       JOIN cockpit.modul a ON a.kennung = m.kennung AND a.aktiv AND a.inhalt_summe = m.inhalt_summe
      WHERE m.stand_nummer = $1 AND m.start_id = $2 AND m.status = 'gescheitert'
        AND NOT EXISTS (
              SELECT 1 FROM cockpit.modul_code_meldung f
                JOIN cockpit.ereignis e ON e.schluessel = 'kern.modul-code-gestoert' AND e.daten->>'meldung' = f.id::text
               WHERE f.kennung = m.kennung AND f.grund = m.grund
                 AND (f.id > coalesce((SELECT max(g.id) FROM cockpit.modul_code_meldung g WHERE g.kennung = m.kennung AND g.status = 'geladen'), 0)
                      OR (m.grund = $3 AND f.stand_nummer = m.stand_nummer)))
      ORDER BY m.kennung`,
    [stand.nummer, id, AUFSEHER_GRUND],
  );
  return ergebnis.rows;
}

export async function modulCodeStoerungenMelden(umgebung: MeldeUmgebung, start: CodeStart): Promise<void> {
  for (const { id, kennung } of await ungemeldeteStoerungen(umgebung.pool, start)) {
    // Der Grund steht nicht im Ereignis: er kann aus dem Modul stammen und ginge an Kanäle außerhalb.
    await kernEreignisMelden(umgebung, { schluessel: 'kern.modul-code-gestoert', daten: { modul: alsKennung(kennung), meldung: id } });
  }
}
