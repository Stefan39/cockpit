/**
 * Ein Mail-Kanal mit zwei Regeln für das Handbuch-Bild der Seite Kanäle (COPI-262). `handbuch-bilder.ts` spielt ihn ein; die
 * Vorschauen verschicken nichts. Gibt es den Kanal schon, ändert ein weiterer Lauf nichts; `demo-daten.ts` räumt ihn wieder ab.
 */
import type pg from 'pg';
import { kanaeleLesen, kanalAnlegen, regelnLesen, regelnSetzen } from '../../src/ereignisse/kanal-speicher.js';
import { geltendeKanaele } from '../../src/ereignisse/regeln.js';
import { ereignisArten, registryLesen } from '../../src/module/manifest/registry.js';

export const DEMO_KANAL = 'Team-Postfach';
/** Daran erkennt ein späterer Lauf den eigenen Kanal, nicht am Namen: „Team-Postfach“ kann auch ein echter heißen. */
const DEMO_ZIEL = 'demo-team@demo.invalid';
const GEMELDET = ['kern.agent-token-neu', 'kern.modul-update'];

export async function demoKanalEinspielen(pool: pg.Pool, akteur: string): Promise<void> {
  const vorhandene = await kanaeleLesen(pool);
  if (vorhandene.some((kanal) => kanal.ziel === DEMO_ZIEL)) {
    return;
  }
  const id = await kanalAnlegen(pool, undefined, { art: 'mail', name: DEMO_KANAL, ziel: DEMO_ZIEL, von: akteur });
  // `regelnSetzen` setzt den Gesamtstand: was für andere Kanäle gilt, muss in der Auswahl stehen, sonst schaltet es ab.
  const arten = ereignisArten(await registryLesen(pool));
  const zeilen = await regelnLesen(pool);
  const bestehende = arten.flatMap((art) =>
    geltendeKanaele(zeilen, art.schluessel)
      .filter((kanalId) => vorhandene.some((kanal) => kanal.id === kanalId))
      .map((kanalId) => `${art.schluessel}|${String(kanalId)}`),
  );
  await regelnSetzen(pool, akteur, new Set([...bestehende, ...GEMELDET.map((schluessel) => `${schluessel}|${String(id)}`)]), arten);
}

/** Räumt den Demo-Kanal samt Regeln ab, in einer Transaktion mit abgeschaltetem Löschschutz (`demo-daten.ts`). */
export async function demoKanalAbraeumen(client: pg.PoolClient): Promise<void> {
  await client.query('DELETE FROM cockpit.ereignis_regel WHERE kanal_id IN (SELECT id FROM cockpit.ereignis_kanal WHERE ziel = $1)', [DEMO_ZIEL]);
  await client.query('DELETE FROM cockpit.ereignis_kanal WHERE ziel = $1', [DEMO_ZIEL]);
}
