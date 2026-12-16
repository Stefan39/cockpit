/**
 * Die Sicherheitsmail an alle Betriebs-Admins (COPI-259, E9): dieselbe Hilfe für jeden Anlass (Zugang eines Betriebs-Admins
 * wiederhergestellt, neue Person in der Betreuung). Gesendet wird an jeden aktivierten, nicht gelöschten Betriebs-Admin;
 * ein Fehler bei einer Adresse hält die übrigen nicht auf und macht die auslösende Handlung nicht rückgängig.
 */
import type pg from 'pg';
import { ROLLE_ADMIN } from '../auth/berechtigung.js';
import type { MailInhalt } from './einladung-mail.js';
import type { Mailversand } from './versand.js';

/** Was die Hilfe zum Melden braucht — Fastifys `request.log` passt. */
export interface SicherheitsMailLog {
  info(nachricht: string): void;
  error(objekt: { grund: string }, nachricht: string): void;
}

/** Die Adressen der aktivierten Betriebs-Admins. */
export async function betriebsAdminAdressen(pool: Pick<pg.Pool, 'query'>): Promise<readonly string[]> {
  const ergebnis = await pool.query<{ email: string }>(
    'SELECT email FROM cockpit."user" WHERE rolle = $1 AND geloescht_am IS NULL AND aktiviert_am IS NOT NULL ORDER BY email',
    [ROLLE_ADMIN],
  );
  return ergebnis.rows.map((zeile) => zeile.email);
}

/** Sendet `inhalt` an alle aktivierten Betriebs-Admins. Ohne Mailversand (kein SMTP) geschieht nichts außer einer Logzeile. */
export async function sicherheitsMailAnAdmins(
  versand: Mailversand | undefined,
  pool: Pick<pg.Pool, 'query'>,
  inhalt: MailInhalt,
  log?: SicherheitsMailLog,
): Promise<void> {
  if (versand === undefined) {
    log?.info('Sicherheitsmail übersprungen, kein Mailversand eingerichtet');
    return;
  }
  let adressen: readonly string[];
  try {
    adressen = await betriebsAdminAdressen(pool);
  } catch (fehler) {
    // Die Mail ist eine Folge, keine Bedingung: scheitert schon das Lesen der Adressen, bleibt die Handlung gültig.
    log?.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Sicherheitsmail: Adressen nicht lesbar');
    return;
  }
  await sicherheitsMailAnAdressen(versand, adressen, inhalt, log);
}

/** Sendet `inhalt` an die Adressen; ein Fehler bei einer hält die übrigen nicht auf. Grundlage jeder Sicherheitsmail. */
export async function sicherheitsMailAnAdressen(versand: Mailversand, adressen: readonly string[], inhalt: MailInhalt, log?: SicherheitsMailLog): Promise<void> {
  for (const email of adressen) {
    try {
      await versand.senden({ an: email, ...inhalt });
    } catch (fehler) {
      log?.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Sicherheitsmail nicht verschickt');
    }
  }
}
