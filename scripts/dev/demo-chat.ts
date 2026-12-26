/**
 * Ein kurzes, erfundenes Gespräch im Assistenten-Kanal eines Vorschau-Kontos, für das Handbuch-Bild des Chats (COPI-262).
 * `handbuch-bilder.ts` spielt es ein, weil `vorschau.ts` das Konto erst beim Start anlegt. Hat der Kanal schon Nachrichten,
 * ändert ein weiterer Lauf nichts.
 */
import type pg from 'pg';
import {
  assistentKanal,
  koordinatorAntwortSpeichern,
  lesestandSetzen,
  nachrichtAlsZugestelltMarkieren,
  nachrichtAnlegen,
  verlaufLesen,
} from '../../src/chat/nachricht-speicher.js';

const GESPRAECH: readonly { readonly frage: string; readonly antwort: string }[] = [
  {
    frage: 'Ist heute etwas Dringendes offen?',
    antwort: 'Ja, eine Sache: Die Webseite antwortet gerade sehr langsam. Alles andere läuft.',
  },
  {
    frage: 'Und hat die Datensicherung geklappt?',
    antwort: 'Ja, die letzte Datensicherung ist vollständig durchgelaufen. Hier müssen Sie nichts tun.',
  },
];

export async function demoChatEinspielen(pool: pg.Pool, benutzerId: string): Promise<void> {
  const kanal = await assistentKanal(pool, benutzerId);
  if ((await verlaufLesen(pool, kanal.id, { hoechstens: 1 })).length > 0) {
    return;
  }
  for (const { frage, antwort } of GESPRAECH) {
    const gestellt = await nachrichtAnlegen(pool, { kanalId: kanal.id, absenderArt: 'mensch', absenderId: benutzerId, inhalt: frage });
    await nachrichtAlsZugestelltMarkieren(pool, gestellt.id);
    const ergebnis = await koordinatorAntwortSpeichern(pool, gestellt.id, antwort, false);
    if (!ergebnis.ok) {
      throw new Error(`Die Demo-Antwort im Chat wurde nicht gespeichert (${ergebnis.grund}).`);
    }
    await lesestandSetzen(pool, benutzerId, kanal.id, ergebnis.nachricht.id);
  }
}
