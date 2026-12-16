/**
 * Die Stellen des Kerns lösen Ereignisse über diese Funktionen aus (COPI-259, E9): speichern, Mail-Zustellungen anlegen und sofort
 * versuchen. Alles ist eine Randnotiz der Handlung — es wirft nie und kostet sie nichts.
 *
 * **Ohne Mailversand (kein SMTP)** entstehen keine Mail-Zustellungen: das Ereignis wird gespeichert und in der Glocke gezeigt, mehr
 * nicht (E9). Eine später eingerichtete Mail holt Vergangenes nicht nach.
 *
 * **Nur beim Wechsel:** `update-verfuegbar` meldet ein neues Cockpit-Ziel nur, wenn es vom zuletzt gemeldeten abweicht;
 * `freigabe-offen` nur, wenn die Zahl offener Freigaben durch die Meldung des Runners steigt.
 */
import type pg from 'pg';
import { offeneFreigaben } from '../pipeline/freigaben.js';
import type { Mailversand } from '../mail/versand.js';
import { ereignisAusloesen, type NeuesEreignis } from './ausloesen.js';
import { KERN_KATALOG } from './kern-ereignisse.js';
import { juengstesEreignisLesen } from './speicher.js';
import { ereignisMailsZustellen } from './zustellen.js';

export interface MeldeLog {
  error(objekt: { grund: string }, nachricht: string): void;
}

export interface MeldeUmgebung {
  readonly pool: pg.Pool;
  readonly versand: Mailversand | undefined;
  readonly jetzt: Date;
  readonly log: MeldeLog;
}

/** Löst ein Kern-Ereignis aus und stellt seine Mails zu. Gibt die Nummer zurück, oder `undefined`, wenn nichts gespeichert wurde. */
export async function kernEreignisMelden(umgebung: MeldeUmgebung, ereignis: NeuesEreignis): Promise<number | undefined> {
  const id = await ereignisAusloesen(umgebung.pool, ereignis, KERN_KATALOG, { mail: umgebung.versand !== undefined, log: umgebung.log });
  if (id !== undefined && umgebung.versand !== undefined) {
    await ereignisMailsZustellen({ pool: umgebung.pool, versand: umgebung.versand, jetzt: umgebung.jetzt, log: umgebung.log }, id);
  }
  return id;
}

/** Die Kennung des Ziels eines Cockpit-Updates: die ersten zwölf Hexstellen des Digests (`sha256:<hex>`). */
export function updateZielKennung(ziel: string): string | undefined {
  return /^sha256:[0-9a-f]{64}$/.test(ziel) ? ziel.slice(7, 19) : undefined;
}

/** Meldet ein neues Update für das Cockpit, wenn sein Ziel vom zuletzt gemeldeten abweicht. */
export async function updateVerfuegbarMelden(umgebung: MeldeUmgebung, ziel: string): Promise<void> {
  const kennung = updateZielKennung(ziel);
  if (kennung === undefined) {
    return;
  }
  const bisher = await juengstesEreignisLesen(umgebung.pool, 'kern.update-verfuegbar').catch(() => undefined);
  if (bisher?.daten.ziel !== kennung) {
    await kernEreignisMelden(umgebung, { schluessel: 'kern.update-verfuegbar', daten: { ziel: kennung } });
  }
}

/** Die Zahl der offenen Freigaben der Pipeline — vor einer Meldung des Runners gelesen, Maß für „gestiegen". */
export async function freigabenZaehlen(pool: pg.Pool): Promise<number | undefined> {
  return (await offeneFreigaben(pool).catch(() => undefined))?.length;
}

/** Meldet offene Freigaben der Pipeline, wenn ihre Zahl gegenüber `vorher` gestiegen ist (eine erneute Anfrage zählt nicht). */
export async function freigabeOffenMelden(umgebung: MeldeUmgebung, vorher: number | undefined): Promise<void> {
  const anzahl = vorher === undefined ? undefined : await freigabenZaehlen(umgebung.pool);
  if (vorher !== undefined && anzahl !== undefined && anzahl > vorher) {
    await kernEreignisMelden(umgebung, { schluessel: 'kern.freigabe-offen', daten: { anzahl } });
  }
}
