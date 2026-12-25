/**
 * Wer Code mitbringen darf (COPI-261, Etappe 4c): die Signatur eines Pakets und die Erlaubnis des Servers. Reine Funktionen,
 * die Installer und Cockpit teilen; Modul-Code wird dabei nie ausgeführt.
 *
 * Die Signatur ist Ed25519 (base64, `cockpit-modul.sig`) über Kennung, Version und die Summe aller Dateien außer ihr selbst.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import type { Paket } from '../../installer/paket.js';
import { quelleLesen, type Quelle } from '../../installer/quelle.js';
import type { ModulManifest } from '../manifest/schema.js';

export const SIGNATUR_DATEI = 'cockpit-modul.sig';

/** Die öffentlichen Schlüssel des Herausgebers (PEM, SPKI); eine Liste, damit ein Wechsel möglich ist. */
export const HERAUSGEBER_SCHLUESSEL: readonly string[] = [
  `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAohWiNK9U9yKoUfx9lc8myBmf1jWEiyV/IqtMZucitOY=
-----END PUBLIC KEY-----
`,
];

export type SignaturErgebnis = 'gueltig' | 'keine' | 'ungueltig';

/** SHA-256 über die nach Pfad sortierten Paare aus Pfad und SHA-256 des Inhalts. */
export function summeBilden(dateien: ReadonlyMap<string, Uint8Array>): string {
  const sha256 = (daten: string | Uint8Array): string => createHash('sha256').update(daten).digest('hex');
  const zeilen = [...dateien.keys()].sort().map((pfad) => `${pfad}\0${sha256(dateien.get(pfad) ?? '')}\n`);
  return sha256(zeilen.join(''));
}

export function summeOhneSignatur(dateien: ReadonlyMap<string, Uint8Array>): string {
  return summeBilden(new Map([...dateien].filter(([pfad]) => pfad !== SIGNATUR_DATEI)));
}

/** Der Text, über den die Signatur geht. */
export function signaturText({ kennung, version }: Pick<ModulManifest, 'kennung' | 'version'>, dateien: ReadonlyMap<string, Uint8Array>): Buffer {
  return Buffer.from(`cockpit-modul\n${kennung}\n${version}\n${summeOhneSignatur(dateien)}`);
}

export function signaturPruefenModul(paket: Pick<Paket, 'roh'>, manifest: ModulManifest, schluessel: readonly string[] = HERAUSGEBER_SCHLUESSEL): SignaturErgebnis {
  const datei = paket.roh.get(SIGNATUR_DATEI);
  if (datei === undefined) {
    return 'keine';
  }
  const base64 = Buffer.from(datei).toString('utf8').trim();
  const signatur = Buffer.from(base64, 'base64');
  // `Buffer.from` überliest alles, was kein Base64 ist: nur die genaue Schreibweise der 64 Bytes zählt.
  if (signatur.length !== 64 || signatur.toString('base64') !== base64) {
    return 'ungueltig';
  }
  const text = signaturText(manifest, paket.roh);
  return schluessel.some((pem) => verify(null, text, createPublicKey(pem), signatur)) ? 'gueltig' : 'ungueltig';
}

export type CodeErlaubnis = { readonly ok: true } | { readonly ok: false; readonly grund: string };

/**
 * Eigene Quellen brauchen die Signatur des Herausgebers, fremde den Eintrag des Servers (`fremderCode`, `besitzer/repo`).
 * Eine falsche Signatur wird nie hingenommen.
 */
export function codeErlaubt(quelle: Quelle, signatur: SignaturErgebnis, fremderCode: readonly string[]): CodeErlaubnis {
  if (!quelle.fremd) {
    return signatur === 'gueltig' ? { ok: true } : { ok: false, grund: 'Module mit Code von diesem Herausgeber brauchen eine gültige Signatur.' };
  }
  const name = `${quelle.besitzer}/${quelle.repo}`.toLowerCase();
  if (!fremderCode.some((eintrag) => eintrag.toLowerCase() === name)) {
    return { ok: false, grund: 'Code aus fremden Quellen erlaubt nur der Server: COCKPIT_FREMDER_CODE.' };
  }
  return signatur === 'ungueltig' ? { ok: false, grund: `Die Signatur in ${SIGNATUR_DATEI} ist ungültig.` } : { ok: true };
}

/** `COCKPIT_FREMDER_CODE`: `besitzer/repo`, durch Komma getrennt. Jede andere Form wirft, damit der Start anhält. */
export function fremderCodeAus(roh: string | undefined): readonly string[] {
  const eintraege = (roh ?? '').split(',').map((eintrag) => eintrag.trim()).filter((eintrag) => eintrag !== '');
  for (const eintrag of eintraege) {
    const quelle = quelleLesen(`https://github.com/${eintrag}`);
    if (!quelle.ok || `${quelle.besitzer}/${quelle.repo}` !== eintrag) {
      throw new Error('COCKPIT_FREMDER_CODE ist ungültig: erwartet besitzer/repo, mehrere durch Komma getrennt.');
    }
  }
  return eintraege;
}
