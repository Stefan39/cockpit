/**
 * Der Tresor für Geheimnisse der Instanz (COPI-259, E7): der Webhook eines Slack-Kanals, das Bot-Token eines Telegram-Kanals.
 * AES-256-GCM mit dem Schlüssel aus `COCKPIT_SCHLUESSEL` (32 Zufallsbyte, **base64**; `openssl rand -base64 32`). Ein
 * verschlüsseltes Geheimnis ist ein Puffer: Version (1 Byte, derzeit 1) | IV (12) | Tag (16) | Daten. Jede Verschlüsselung
 * bekommt einen frischen IV; ein verändertes Byte, ein anderer Schlüssel oder eine unbekannte Version werfen beim
 * Entschlüsseln.
 *
 * Ohne Schlüssel gibt es keinen Tresor (`undefined`): Slack und Telegram lassen sich dann nicht anlegen, vorhandene
 * schlagen mit `kein-schluessel` fehl. Ein Schlüssel in falscher Form hält den Start an. Weder der Schlüssel noch ein
 * Klartext steht je in einer Meldung. Die Rotation des Schlüssels folgt später (Design [B]).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface Tresor {
  verschluesseln(klartext: string): Buffer;
  /** Wirft, wenn der Puffer verändert wurde, zu kurz ist oder nicht mit diesem Schlüssel verschlüsselt wurde. */
  entschluesseln(geheim: Buffer): string;
}

const VERSION = 1;
const IV_LAENGE = 12;
const TAG_LAENGE = 16;
const KOPF = 1 + IV_LAENGE + TAG_LAENGE;
const SCHLUESSEL_LAENGE = 32;
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

const FALSCHE_FORM = 'COCKPIT_SCHLUESSEL hat nicht die erwartete Form: 32 Byte als base64 (zum Beispiel `openssl rand -base64 32`).';

function schluesselLesen(wert: string): Buffer {
  const schluessel = BASE64.test(wert) ? Buffer.from(wert, 'base64') : undefined;
  if (schluessel?.length !== SCHLUESSEL_LAENGE) {
    throw new Error(FALSCHE_FORM);
  }
  return schluessel;
}

/** Der Tresor mit diesem Schlüssel (32 Byte), auch für kurzlebige Werte mit einem Schlüssel nur im Prozess (`auth/versiegelt.ts`). */
export function tresorMitSchluessel(schluessel: Buffer): Tresor {
  return {
    verschluesseln(klartext: string): Buffer {
      const iv = randomBytes(IV_LAENGE);
      const verschluesseler = createCipheriv('aes-256-gcm', schluessel, iv);
      const daten = Buffer.concat([verschluesseler.update(klartext, 'utf8'), verschluesseler.final()]);
      return Buffer.concat([Buffer.from([VERSION]), iv, verschluesseler.getAuthTag(), daten]);
    },
    entschluesseln(geheim: Buffer): string {
      if (geheim.length < KOPF || geheim[0] !== VERSION) {
        throw new Error('Das Geheimnis hat nicht das erwartete Format.');
      }
      const iv = geheim.subarray(1, 1 + IV_LAENGE);
      const tag = geheim.subarray(1 + IV_LAENGE, KOPF);
      const entschluesseler = createDecipheriv('aes-256-gcm', schluessel, iv);
      entschluesseler.setAuthTag(tag);
      try {
        return Buffer.concat([entschluesseler.update(geheim.subarray(KOPF)), entschluesseler.final()]).toString('utf8');
      } catch {
        throw new Error('Das Geheimnis lässt sich nicht entschlüsseln.');
      }
    },
  };
}

/** Der Tresor aus der Umgebung; ohne (oder mit leerem) Wert `undefined`, bei falscher Länge oder Form ein Fehler ohne den Wert. */
export function tresorAusUmgebung(wert: string | undefined): Tresor | undefined {
  const roh = wert?.trim() ?? '';
  return roh === '' ? undefined : tresorMitSchluessel(schluesselLesen(roh));
}
