/**
 * Das Siegel der Bestätigung in der Aktion (COPI-277): Braucht eine Aktion einen zweiten Faktor, trägt die Bestätigungsseite die
 * ursprünglichen Eingaben verschlüsselt mit, und nach dem Faktor läuft die Aktion mit genau diesen Eingaben weiter.
 *
 *   * **Verschlüsselt und unveränderbar** (AES-256-GCM, `geheimnisse/tresor.ts`): unter den Eingaben kann ein Secret sein. Es steht
 *     nie im Klartext in der Seite, und niemand kann der Bestätigung andere Eingaben unterschieben.
 *   * **Gebunden** an Sitzung, Konto und Adresse. Ob sie passen, prüft der Aufrufer (`server/frische.ts`).
 *   * **Zehn Minuten** gültig, und wegen der Einmal-Nummer führt es höchstens einmal zu einer Ausführung.
 *
 * Schlüssel und verbrauchte Nummern leben nur im Speicher des Prozesses, nie mit `COCKPIT_SCHLUESSEL`: nach einem Neustart gilt kein
 * altes Siegel mehr.
 */
import { randomBytes } from 'node:crypto';
import { tresorMitSchluessel } from '../geheimnisse/tresor.js';
import { BESTAETIGUNG_GUELTIG_MS } from './bestaetigung.js';

/** So lang darf ein Siegel sein (Zeichen); ein größeres stellt `server/frische.ts` nicht aus, und `oeffnen` nimmt es nicht an. */
export const SIEGEL_HOECHSTENS = 256 * 1024;

const FORM = /^[A-Za-z0-9_-]+$/;
const NUMMER_LAENGE = 16;

export interface Vorhaben {
  readonly sitzungId: string;
  readonly benutzerId: string;
  /** Pfad samt Abfrage des POST. */
  readonly adresse: string;
  readonly koerper: Readonly<Record<string, unknown>>;
  /** Ein Satz, worum es geht; steht auf der Bestätigungsseite. */
  readonly anlass: string;
  /** Die Seite, von der die Aktion kam. */
  readonly zurueck: string;
}

export interface GeoeffnetesVorhaben extends Vorhaben {
  /** Die Einmal-Nummer dieses Siegels. */
  readonly nummer: string;
}

interface Inhalt {
  readonly vorhaben: Vorhaben;
  readonly nummer: string;
  readonly bis: number;
}

export interface Siegel {
  versiegeln(vorhaben: Vorhaben): string;
  /** `undefined`: unlesbar, verändert, mit einem anderen Schlüssel versiegelt oder abgelaufen. */
  oeffnen(wert: unknown): GeoeffnetesVorhaben | undefined;
  /** Ob die Nummer schon verbraucht ist; ändert nichts. Bei gleichzeitigen Anfragen entscheidet erst `verbrauchen`. */
  verbraucht(nummer: string): boolean;
  /** Verbraucht die Nummer, unteilbar. `false`: schon verbraucht. */
  verbrauchen(nummer: string): boolean;
}

export function siegelBauen(jetzt: () => Date): Siegel {
  const tresor = tresorMitSchluessel(randomBytes(32));
  /** Verbrauchte Nummern und ab wann ihr Siegel sicher abgelaufen ist. */
  const verbrauchte = new Map<string, number>();

  function inhaltLesen(wert: string): Inhalt | undefined {
    try {
      // Was sich entschlüsseln lässt, hat dieser Prozess selbst geschrieben.
      return JSON.parse(tresor.entschluesseln(Buffer.from(wert, 'base64url'))) as Inhalt;
    } catch {
      return undefined;
    }
  }

  return {
    versiegeln(vorhaben) {
      const inhalt: Inhalt = {
        vorhaben,
        nummer: randomBytes(NUMMER_LAENGE).toString('base64url'),
        bis: jetzt().getTime() + BESTAETIGUNG_GUELTIG_MS,
      };
      return tresor.verschluesseln(JSON.stringify(inhalt)).toString('base64url');
    },

    oeffnen(wert) {
      if (typeof wert !== 'string' || wert.length > SIEGEL_HOECHSTENS || !FORM.test(wert)) {
        return undefined;
      }
      const inhalt = inhaltLesen(wert);
      return inhalt !== undefined && inhalt.bis > jetzt().getTime() ? { ...inhalt.vorhaben, nummer: inhalt.nummer } : undefined;
    },

    verbraucht: (nummer) => verbrauchte.has(nummer),

    verbrauchen(nummer) {
      const nun = jetzt().getTime();
      for (const [alte, bis] of verbrauchte) {
        if (bis <= nun) {
          verbrauchte.delete(alte);
        }
      }
      if (verbrauchte.has(nummer)) {
        return false;
      }
      // Ein Siegel ist nie jünger als jetzt: danach ist es in jedem Fall abgelaufen.
      verbrauchte.set(nummer, nun + BESTAETIGUNG_GUELTIG_MS);
      return true;
    },
  };
}
