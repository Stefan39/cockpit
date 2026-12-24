/**
 * Die Stellen des Kerns lösen Ereignisse über diese Funktionen aus (COPI-259, E9): speichern, Zustellungen anlegen und die Mail eines
 * Sicherheitsereignisses sofort versuchen (alles andere stellt der Takt zu, `zustellung.ts`). Alles ist eine Randnotiz der Handlung — es wirft nie und kostet sie nichts.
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
import type { Abfrager } from '../auth/protokoll.js';
import { ereignisAusloesen, type NeuesEreignis } from './ausloesen.js';
import { KERN_KATALOG } from './kern-ereignisse.js';
import { juengstesEreignisLesen } from './speicher.js';
import { ereignisZustellen, sofortAbhaengigkeiten } from './zustellung.js';

export interface MeldeLog {
  error(objekt: { grund: string }, nachricht: string): void;
}

export interface MeldeUmgebung {
  readonly pool: pg.Pool;
  readonly versand: Mailversand | undefined;
  readonly jetzt: Date;
  readonly log: MeldeLog;
  /** Die Instanz des Betreibers: gilt für die Sichtbarkeit persönlicher Wege wie im Zugangsleser (Standard: nein). */
  readonly betreiberInstanz: boolean;
}

/** Die gerade laufenden Zustellungen: nur damit Tests und das geordnete Beenden auf sie warten können. */
const laufend = new Set<Promise<void>>();

/** Wartet, bis alle gestarteten Zustellungen durch sind (Tests, Herunterfahren). */
export async function zustellungenAbwarten(): Promise<void> {
  await Promise.all([...laufend]);
}

/**
 * Löst ein Kern-Ereignis aus und startet die Zustellung seiner Mails, **ohne auf sie zu warten**: ein langsamer oder hängender
 * Mailserver darf die Anfrage nicht aufhalten. Scheitert sie, bleibt die Zeile `offen` und das Log nennt es; ein Fehler wird nie
 * geworfen. Gibt die Nummer zurück, oder `undefined`, wenn nichts gespeichert wurde.
 */
export async function kernEreignisMelden(umgebung: MeldeUmgebung, ereignis: NeuesEreignis): Promise<number | undefined> {
  const id = await kernEreignisSpeichern(umgebung.pool, umgebung, ereignis);
  if (id !== undefined) {
    zustellungStarten(umgebung, id);
  }
  return id;
}

/**
 * Nur der erste Schritt von `kernEreignisMelden`, für ein Ereignis, ohne das die Handlung nicht gelten soll: in deren Transaktion mit
 * `db`, danach `zustellungStarten`. `undefined`: nicht gespeichert, die Transaktion ist zurückzunehmen.
 */
export function kernEreignisSpeichern(db: Abfrager, { versand, log, betreiberInstanz }: MeldeUmgebung, ereignis: NeuesEreignis): Promise<number | undefined> {
  return ereignisAusloesen(db, ereignis, KERN_KATALOG, { mail: versand !== undefined, log, betreiberInstanz });
}

/** Startet die Zustellung der Mails eines gespeicherten Ereignisses, ohne auf sie zu warten. */
export function zustellungStarten({ pool, versand, log, jetzt }: MeldeUmgebung, id: number): void {
  if (versand === undefined) {
    return;
  }
  const zustellung = ereignisZustellen(sofortAbhaengigkeiten(pool, versand, log), id, jetzt)
    .then(() => undefined)
    .catch((fehler: unknown) => {
      log.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Ereignis: Zustellung abgebrochen');
    });
  laufend.add(zustellung);
  void zustellung.finally(() => laufend.delete(zustellung));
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

declare module 'fastify' {
  interface FastifyInstance {
    /** `COCKPIT_BETREIBER_INSTANZ`: die Rechte der persönlichen Wege beim Auslösen von Ereignissen (`MeldeUmgebung`). */
    betreiberInstanz: boolean;
  }
}
