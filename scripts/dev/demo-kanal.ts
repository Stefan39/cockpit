/**
 * Ein Mail-Kanal mit zwei Regeln für das Handbuch-Bild der Seite Kanäle (COPI-262). `handbuch-bilder.ts` spielt ihn ein; die
 * Vorschauen verschicken nichts. Gibt es den Kanal schon, ändert ein weiterer Lauf nichts.
 */
import type pg from 'pg';
import { kanaeleLesen, kanalAnlegen, regelnSetzen } from '../../src/ereignisse/kanal-speicher.js';
import { ereignisArten, registryLesen } from '../../src/module/manifest/registry.js';

export const DEMO_KANAL = 'Team-Postfach';
const GEMELDET = ['kern.agent-token-neu', 'kern.modul-update'];

export async function demoKanalEinspielen(pool: pg.Pool, akteur: string): Promise<void> {
  if ((await kanaeleLesen(pool)).some((kanal) => kanal.name === DEMO_KANAL)) {
    return;
  }
  const id = await kanalAnlegen(pool, undefined, { art: 'mail', name: DEMO_KANAL, ziel: 'demo-team@demo.invalid', von: akteur });
  await regelnSetzen(pool, akteur, new Set(GEMELDET.map((schluessel) => `${schluessel}|${String(id)}`)), ereignisArten(await registryLesen(pool)));
}
