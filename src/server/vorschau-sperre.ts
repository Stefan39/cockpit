/**
 * Die Sperre der Ansicht als Rolle (COPI-259, E6, Review Focus 4): solange das Vorschau-Cookie für dieses Konto gilt, antwortet jede
 * Anfrage außer GET und HEAD mit `403` (Seite oder JSON, `fehlerseite.ts`), bevor ein Handler läuft — auch an Seiten von Modulen und an `/benutzer/:id/…`. Kein Handler muss
 * daran denken. Ausgenommen sind nur das Beenden der Vorschau, das Abmelden und Better Auth (`/api/auth/…`).
 *
 * Ein Cookie, das nicht gilt (abgelaufen, fremdes Konto, verändert), ändert nichts und wird gelöscht. Ohne Cookie kostet der Haken
 * nichts: er liest den Zugang nur, wenn die Anfrage das Cookie trägt.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZugangLesen } from '../auth/berechtigung.js';
import { VORSCHAU_COOKIE_LOESCHEN, vorschauWertAusKopf } from '../auth/vorschau.js';
import { fehlerseiteSenden } from './fehlerseite.js';
import { VORSCHAU_BEENDEN_PFAD } from './vorschau-pfad.js';

export { VORSCHAU_BEENDEN_PFAD };

const LESEND = new Set(['GET', 'HEAD']);

/** Die schreibenden Wege, die in der Vorschau gelten: Beenden, Abmelden und Better Auth. */
export function vorschauAusnahme(pfad: string): boolean {
  // Der rohe Pfad, wie der Router ihn sieht: nichts wird normalisiert, und was nach Umweg aussieht (`..`, `%`, `\\`), gilt nicht als Ausnahme.
  if (/\.\.|%|\\/.test(pfad)) {
    return false;
  }
  return pfad === VORSCHAU_BEENDEN_PFAD || pfad === '/abmelden' || pfad.startsWith('/api/auth/');
}

/** Der Pfad der Anfrage ohne Abfrage, roh. */
const rohPfad = (url: string): string => url.split('?', 1)[0] ?? '';

/** Abmelden und Better Auth beenden die Ansicht mit: eine neue Sitzung setzt sie nicht fort. */
const BEENDET_VORSCHAU = (pfad: string): boolean => pfad === '/abmelden' || pfad.startsWith('/api/auth/');

/** `zugangLesen` muss der Leser mit der Schicht der Ansicht sein; sonst gibt es keine Vorschau, die zu sperren wäre. */
export function registriereVorschauSperre(app: FastifyInstance, zugangLesen: ZugangLesen): void {
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    if (vorschauWertAusKopf(request.headers.cookie) === undefined) {
      return;
    }
    const zugang = await zugangLesen(request);
    if (zugang.vorschau === undefined) {
      if (zugang.angemeldet) {
        reply.header('set-cookie', VORSCHAU_COOKIE_LOESCHEN);
      }
      return;
    }
    const pfad = rohPfad(request.url);
    if (LESEND.has(request.method)) {
      return;
    }
    if (vorschauAusnahme(pfad)) {
      if (BEENDET_VORSCHAU(pfad)) {
        reply.header('set-cookie', VORSCHAU_COOKIE_LOESCHEN);
      }
      return;
    }
    request.log.warn('Vorschau: schreibende Anfrage abgewiesen');
    await fehlerseiteSenden(app, request, reply, 403, 'vorschau');
  });
}
