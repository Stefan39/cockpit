/**
 * Meldet eine Aktion der vertretenden Person (COPI-259, E5) an alle Betriebs-Admins: Einladung, zurückgesetzter zweiter Faktor,
 * beantragte Adresse. Nur wer gerade vertritt löst es aus; sonst und ohne Mailversand geschieht nichts. Die Mail ist eine Folge,
 * keine Bedingung: ein Fehler beim Lesen des Namens oder Senden macht die Aktion nicht rückgängig.
 */
import type pg from 'pg';
import type { Zugang } from '../auth/berechtigung.js';
import { vertretungAktionMailBauen, type VertretungAktion } from './admin-vertretung-mail.js';
import { sicherheitsMailAnAdmins, type SicherheitsMailLog } from './sicherheit-mail.js';
import type { Mailversand } from './versand.js';

export async function vertretungAktionMelden(
  umgebung: { readonly pool: pg.Pool; readonly versand: Mailversand | undefined; readonly jetzt: Date; readonly log: SicherheitsMailLog },
  zugang: Zugang,
  aktion: VertretungAktion,
  konto: string,
): Promise<void> {
  if (zugang.vertretungBis === undefined || umgebung.versand === undefined) {
    return;
  }
  try {
    const zeile = await umgebung.pool.query<{ name: string }>('SELECT name FROM cockpit."user" WHERE id = $1', [zugang.benutzerId]);
    const inhalt = vertretungAktionMailBauen({ vertretung: zeile.rows[0]?.name ?? 'unbekannt', aktion, konto }, umgebung.jetzt);
    await sicherheitsMailAnAdmins(umgebung.versand, umgebung.pool, inhalt, umgebung.log);
  } catch (fehler) {
    umgebung.log.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Vertretung: Meldung an die Betriebs-Admins nicht verschickt');
  }
}
