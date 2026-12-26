/**
 * Der Nachweis eines vorhandenen Faktors (COPI-94, herausgelöst mit COPI-277): Passkey-Antwort oder Code prüfen, samt
 * Sperre, Zählern und Protokoll. Die Fehlversuche zählen auf dasselbe Konto-Budget wie der Codeschritt der Anmeldung
 * (`code-konto`), und es wird **erst reserviert, dann geprüft** — sonst liefen gleichzeitige Versuche gemeinsam durch
 * die Grenze.
 *
 * Herkunft und Sitzung prüft der Aufrufer; auch das Cookie und die Antwort an den Browser sind seine Sache.
 */
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { ersatzcodeEinloesen } from '../auth/ersatzcode.js';
import type { BestaetigterFaktor } from '../auth/faktor-bestaetigung.js';
import { faktorenLesen } from '../auth/faktoren.js';
import type { CockpitAuth } from '../auth/konfiguration.js';
import { anmeldungsAntwortLesen, bestaetigungPruefen } from '../auth/passkey-anmeldung.js';
import { passkeyKonfiguration, type PasskeyKonfiguration } from '../auth/passkey.js';
import { protokollNotieren } from '../auth/protokoll.js';
import { sperrePruefen, versuchReservieren, zaehlerZuruecksetzen } from '../auth/ratenbegrenzung.js';
import { text } from './routes/formular.js';

/** Sechs Ziffern: ein Code der App. Alles andere wird als Ersatzcode versucht. */
const TOTP_FORM = /^\d{6}$/;

/** Die Meldung nach einem abgelehnten Versuch, überall dieselbe: sie verrät nicht, ob der Code falsch war oder die Sperre greift. */
export const FEHLER_BESTAETIGUNG = 'Die Bestätigung ist nicht gelungen. Bitte erneut versuchen – nach mehreren Fehlversuchen ist sie 15 Minuten gesperrt.';

export type Nachweis = { readonly ok: true; readonly faktor: BestaetigterFaktor } | { readonly ok: false };

export interface FaktorNachweis {
  /** Sperre, Reservierung, Prüfung, Zähler, Protokoll. Genau eins von `code` und `antwort` zählt; `antwort` geht vor. */
  pruefen(request: FastifyRequest, benutzerId: string, eingabe: { code?: unknown; antwort?: unknown }): Promise<Nachweis>;
  /** Hat das Konto einen Passkey und die Instanz eine Basis-URL? */
  passkeyMoeglich(benutzerId: string): Promise<boolean>;
}

export function faktorNachweisBauen(abh: { auth: CockpitAuth; pool: pg.Pool; jetzt: () => Date; basisUrl?: string }): FaktorNachweis {
  const { auth, pool, jetzt } = abh;
  const konfiguration: PasskeyKonfiguration | undefined = abh.basisUrl === undefined ? undefined : passkeyKonfiguration(abh.basisUrl);

  /** Ob noch ein Versuch frei ist; wenn ja, ist er damit verbraucht. */
  async function versuchErlaubt(request: FastifyRequest, benutzerId: string): Promise<boolean> {
    const nun = jetzt();
    if (await sperrePruefen(pool, 'code-konto', benutzerId, nun)) {
      return false;
    }
    const stand = await versuchReservieren(pool, 'code-konto', benutzerId, nun);
    if (stand.neuGesperrt) {
      await protokollNotieren(pool, request.log, { art: 'sperre_ausgeloest', akteur: 'system', ziel: benutzerId, einzelheiten: { sperre: 'code-konto' } });
    }
    return stand.erlaubt;
  }

  /**
   * Welcher Faktor den Code bestätigt, oder keiner. Nach der Form entschieden, wie bei der Anmeldung: sechs Ziffern
   * sind ein Code der App (nur mit geprüfter App), alles andere ein Ersatzcode — erst aus der eigenen Tabelle, dann
   * einer der App. Better Auth prüft mit Sitzung, ohne eine neue anzulegen.
   */
  async function codePruefen(request: FastifyRequest, benutzerId: string, code: string): Promise<BestaetigterFaktor | undefined> {
    if (code.length === 0) {
      return undefined;
    }
    const headers = fromNodeHeaders(request.headers);
    const { totp } = await faktorenLesen(pool, auth, benutzerId);
    try {
      if (TOTP_FORM.test(code)) {
        if (!totp) {
          return undefined;
        }
        await auth.api.verifyTOTP({ body: { code }, headers });
        return 'totp';
      }
      if (await ersatzcodeEinloesen(pool, benutzerId, code)) {
        return 'ersatzcode';
      }
      if (!totp) {
        return undefined;
      }
      await auth.api.verifyBackupCode({ body: { code, disableSession: true }, headers });
      return 'ersatzcode';
    } catch {
      // Ein falscher Code kommt von Better Auth als Fehler.
      return undefined;
    }
  }

  async function codeNachweisen(request: FastifyRequest, benutzerId: string, code: unknown): Promise<BestaetigterFaktor | undefined> {
    const faktor = await codePruefen(request, benutzerId, text(code));
    if (faktor === undefined) {
      request.log.warn('Sicherheit: Bestätigung mit Code abgelehnt');
    }
    return faktor;
  }

  async function passkeyNachweisen(request: FastifyRequest, benutzerId: string, wert: unknown): Promise<BestaetigterFaktor | undefined> {
    const antwort = anmeldungsAntwortLesen(text(wert));
    const ergebnis =
      antwort === undefined || konfiguration === undefined
        ? undefined
        : await bestaetigungPruefen(pool, konfiguration, benutzerId, antwort, jetzt());
    if (ergebnis?.ok !== true) {
      // Der Grund steht im Log, nie in der Antwort; ein zurückgegangener Zähler kann ein kopierter Passkey sein.
      request.log.warn({ grund: ergebnis?.grund ?? 'form' }, 'Sicherheit: Bestätigung mit Passkey abgelehnt');
      return undefined;
    }
    return 'passkey';
  }

  return {
    async pruefen(request, benutzerId, eingabe) {
      if (!(await versuchErlaubt(request, benutzerId))) {
        return { ok: false };
      }
      const faktor =
        eingabe.antwort === undefined
          ? await codeNachweisen(request, benutzerId, eingabe.code)
          : await passkeyNachweisen(request, benutzerId, eingabe.antwort);
      if (faktor === undefined) {
        return { ok: false };
      }
      await zaehlerZuruecksetzen(pool, 'code-konto', benutzerId);
      if (faktor === 'ersatzcode') {
        await protokollNotieren(pool, request.log, { art: 'ersatzcode_verwendet', akteur: benutzerId });
      }
      await protokollNotieren(pool, request.log, { art: 'faktor_bestaetigt', akteur: benutzerId, einzelheiten: { faktor } });
      return { ok: true, faktor };
    },

    async passkeyMoeglich(benutzerId) {
      return konfiguration !== undefined && (await faktorenLesen(pool, auth, benutzerId)).passkeys.length > 0;
    },
  };
}
