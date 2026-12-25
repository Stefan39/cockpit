/**
 * Meldet als `kern.update-fehlgeschlagen` (COPI-261) jeden gescheiterten Antrag, im Minutentakt des Cockpits: gleich ob ihn der
 * Admin-Agent (Agenten-API) oder das Server-Kommando `kern-update` gemeldet hat. Wie beim Installer schreibt, wer den Fehlschlag
 * kennt, nur den Stand; das Ereignis löst das Cockpit aus, denn nur es weiß, ob Mailversand eingerichtet ist. Je Antrag einmal.
 *
 * Installationen (`modul-installieren`) zählen nicht: sie führt der Installer aus, ihren Grund zeigt die Modulseite. Ein
 * Fehlschlag, der älter ist, als die Glocke zurückreicht, wird nicht mehr gemeldet — sonst meldete das erste Cockpit mit diesem
 * Ereignis die ganze Vergangenheit.
 */
import type { Abfrager } from '../auth/protokoll.js';
import { GLOCKE_MODUL_TAGE } from '../ereignisse/glocke.js';
import { kernEreignisMelden, type MeldeUmgebung } from '../ereignisse/melden.js';

interface Fehlschlag {
  readonly id: number;
  readonly art: string;
}

async function ungemeldeteFehlschlaege(db: Abfrager, seit: Date): Promise<readonly Fehlschlag[]> {
  const ergebnis = await db.query<Fehlschlag>(
    `SELECT i.id::float8 AS id, i.art
       FROM cockpit.eingriff i
      WHERE i.art IN ('cockpit-image', 'modul') AND i.status = 'fehlgeschlagen' AND i.abgeschlossen_am >= $1
        AND NOT EXISTS (SELECT 1 FROM cockpit.ereignis e WHERE e.schluessel = 'kern.update-fehlgeschlagen' AND e.daten->>'eingriff' = i.id::text)
      ORDER BY i.id`,
    [seit],
  );
  return ergebnis.rows;
}

export async function updateFehlschlaegeMelden(umgebung: MeldeUmgebung): Promise<void> {
  const seit = new Date(umgebung.jetzt.getTime() - GLOCKE_MODUL_TAGE * 24 * 60 * 60 * 1000);
  for (const { id, art } of await ungemeldeteFehlschlaege(umgebung.pool, seit)) {
    // Ohne den Grund: er ist Freitext des Agenten und ginge an Kanäle außerhalb.
    await kernEreignisMelden(umgebung, { schluessel: 'kern.update-fehlgeschlagen', daten: { eingriff: id, art } });
  }
}
