/**
 * Welche Version eines Moduls neuer ist (COPI-261). Tags sind Fremdtext: es zählt nur `v<semver>` ohne Build-Angabe, wie im
 * Manifest, und nur bis zu der Länge, die die Datenbank speichert. Ohne Netz; das Cockpit benutzt es auch.
 */
import semver from 'semver';
import { istSemver } from '../module/manifest/schema.js';

const VERSION_HOECHSTENS = 100;

/**
 * Die höchste Version der Tags, die echt neuer ist als `installiert`. Vorabversionen zählen nur, wenn selbst eine installiert ist
 * (H2).
 */
export function neuesteVersion(tags: readonly string[], installiert: string): string | undefined {
  if (!istSemver(installiert)) {
    return undefined;
  }
  const mitVorab = semver.prerelease(installiert) !== null;
  const neuer = tags
    .filter((tag) => tag.startsWith('v') && tag.length <= VERSION_HOECHSTENS + 1)
    .map((tag) => tag.slice(1))
    .filter((version) => istSemver(version) && (mitVorab || semver.prerelease(version) === null) && semver.gt(version, installiert));
  return semver.rsort(neuer)[0];
}

/** Ein gespeicherter Fund, wenn er noch neuer ist: seit der Prüfung kann installiert worden sein. */
export function nochNeuer(gefunden: string | null, installiert: string): string | undefined {
  return gefunden === null ? undefined : neuesteVersion([`v${gefunden}`], installiert);
}
