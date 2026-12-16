/**
 * Die Oberfläche spricht Sie an (COPI-259, Punkt 100): kein „du", „dein", „dir" und „dich" in den Texten der Views. Die
 * Kommentare (`<%/* … *\/%>`, Entwicklerprosa) zählen nicht. Mails prüft `MailTemplateConsistencyTest`-artig der Text der
 * Mail-Bausteine in `src/mail`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DU = /\b(du|dich|dir|dein\w*|euch|euer\w*)\b/i;

function dateien(ordner: string, endung: string): string[] {
  return readdirSync(ordner).flatMap((name) => {
    const pfad = join(ordner, name);
    return statSync(pfad).isDirectory() ? dateien(pfad, endung) : pfad.endsWith(endung) ? [pfad] : [];
  });
}

const ohneKommentare = (text: string): string => text.replace(/<%\/\*[\s\S]*?\*\/%>/g, '').replace(/<!--[\s\S]*?-->/g, '');

describe('Anrede „Sie" in der Oberfläche', () => {
  it('kein „du" in den Views', () => {
    const treffer = dateien('views', '.eta').flatMap((pfad) =>
      ohneKommentare(readFileSync(pfad, 'utf8'))
        .split('\n')
        .filter((zeile) => DU.test(zeile))
        .map((zeile) => `${pfad}: ${zeile.trim().slice(0, 120)}`),
    );
    expect(treffer).toEqual([]);
  });

  it.each([
    ['die Mails', dateien('src/mail', '.ts')],
    ['die Glocke und „Zu tun"', ['src/posteingang/push.ts', 'src/posteingang/lesen.ts', 'src/posteingang/zu-tun.ts']],
    ['die Rückmeldung des Moduls', ['src/server/routes/modul-ziel.ts']],
  ])('kein „du" in den Texten von %s', (_name, pfade) => {
    const treffer = pfade.flatMap((pfad) =>
      readFileSync(pfad, 'utf8')
        .split('\n')
        .filter((zeile) => !/^\s*(\*|\/\/|\/\*)/.test(zeile) && /['"`„][^'"`“]*\b(du|dich|dir|dein\w*)\b[^'"`“]*['"`“]/i.test(zeile))
        .map((zeile) => `${pfad}: ${zeile.trim().slice(0, 120)}`),
    );
    expect(treffer).toEqual([]);
  });
});
