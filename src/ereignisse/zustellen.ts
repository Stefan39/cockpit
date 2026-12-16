/**
 * Die Zustellung per Mail (COPI-259, E9): jede offene Zeile `weg = 'mail'` eines Ereignisses wird versucht, sobald die
 * Transaktion mit dem Ereignis durch ist. Die Adresse wird erst hier aus der Konto-ID (`ziel`) gelesen, der Text aus den Daten des
 * Ereignisses gebaut (`ereignis-mail.ts`).
 *
 * **Ausgang eines Versuchs:** `zugestellt`; oder, wenn es nie gehen wird (Konto gelöscht, kein Text), `fehlgeschlagen` mit dem
 * Code `kein-ziel` bzw. `kein-inhalt`; oder bei einem Fehler des Versands `offen` mit `naechster_versuch_am`, nach dem
 * `MAIL_VERSUCHE_HOECHSTENS`. Versuch `fehlgeschlagen` mit dem Code `versand-fehler`. Der Code ist nie ein Text des Transports: er
 * könnte Adresse oder Inhalt tragen. Wiederholt wird hier nicht; das übernimmt der Takt der Kanäle (Task 7) mit den offenen Zeilen.
 * Eine Zustellung macht nie die Handlung rückgängig, die das Ereignis ausgelöst hat.
 */
import type pg from 'pg';
import type { Abfrager } from '../auth/protokoll.js';
import type { Mailversand } from '../mail/versand.js';
import { ereignisMailBauen } from './ereignis-mail.js';
import { offeneZustellungenLesen, zustellStandSetzen, type ZustellStand, type Zustellung } from './speicher.js';

export const MAIL_VERSUCHE_HOECHSTENS = 3;
/** So lange wartet eine offene Zustellung bis zum nächsten Versuch. */
export const MAIL_WIEDERHOLUNG_MINUTEN = 5;

export interface ZustellUmgebung {
  readonly pool: Pick<pg.Pool, 'query'>;
  readonly versand: Mailversand;
  readonly jetzt: Date;
  readonly log?: { error(objekt: { grund: string }, nachricht: string): void };
}

async function adresseLesen(db: Abfrager, kontoId: string): Promise<string | undefined> {
  const ergebnis = await db.query<{ email: string }>('SELECT email FROM cockpit."user" WHERE id = $1 AND geloescht_am IS NULL', [kontoId]);
  return ergebnis.rows[0]?.email;
}

/** Versucht eine Mail-Zustellung und gibt den Ausgang zurück (ohne ihn zu speichern). */
async function versuchen(umgebung: ZustellUmgebung, zustellung: Zustellung): Promise<ZustellStand> {
  const adresse = await adresseLesen(umgebung.pool, zustellung.ziel);
  if (adresse === undefined) {
    return { zustand: 'fehlgeschlagen', fehler: 'kein-ziel' };
  }
  const inhalt = await ereignisMailBauen(umgebung.pool, zustellung.ereignis, zustellung.ziel);
  if (inhalt === undefined) {
    return { zustand: 'fehlgeschlagen', fehler: 'kein-inhalt' };
  }
  try {
    await umgebung.versand.senden({ an: adresse, ...inhalt });
    return { zustand: 'zugestellt' };
  } catch {
    // Nur ein Code: die Meldung des Transports könnte Adresse oder Inhalt tragen.
    return zustellung.versuche + 1 >= MAIL_VERSUCHE_HOECHSTENS
      ? { zustand: 'fehlgeschlagen', fehler: 'versand-fehler' }
      : { zustand: 'offen', fehler: 'versand-fehler', naechsterVersuch: new Date(umgebung.jetzt.getTime() + MAIL_WIEDERHOLUNG_MINUTEN * 60_000) };
  }
}

/** Versucht eine Zustellung und hält den Ausgang fest. Wirft nie. */
export async function mailZustellen(umgebung: ZustellUmgebung, zustellung: Zustellung): Promise<void> {
  try {
    await zustellStandSetzen(umgebung.pool, zustellung.id, await versuchen(umgebung, zustellung));
  } catch (fehler) {
    umgebung.log?.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Ereignis: Zustellung nicht festgehalten');
  }
}

/** Stellt alle offenen Mail-Zustellungen eines Ereignisses zu, eine nach der anderen. */
export async function ereignisMailsZustellen(umgebung: ZustellUmgebung, ereignisId: number): Promise<void> {
  try {
    for (const zustellung of await offeneZustellungenLesen(umgebung.pool, ereignisId, 'mail')) {
      await mailZustellen(umgebung, zustellung);
    }
  } catch (fehler) {
    umgebung.log?.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Ereignis: Zustellungen nicht lesbar');
  }
}
