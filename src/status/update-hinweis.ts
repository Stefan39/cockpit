/**
 * Der Hinweis „Update verfügbar" neben der Cockpit-Version (COPI-84) — nur für Konten mit `technik_sehen` (Betreuer).
 *
 * **Warum nicht für die Kundenrollen.** ADR 13.1 gibt der Kundensicht nur die Sätze „Aktuell./Update angefragt./Update
 * fehlgeschlagen" und lädt nie Daten der Versions-Wache (`versionen-speicher.ts`). Ein Hinweis mit dem Text der Wache
 * wäre ein Rohbefund; er wird für Kundenrollen deshalb nicht einmal abgefragt.
 *
 * **Dieselbe Quelle wie die Karte „Versionen"** der Einstellungen: der jüngste Befund der Wache `VERSIONS_WACHE`; gelb
 * heißt „Update verfügbar", außer das gemeldete Ziel läuft schon (`cockpitZielUeberholt`). Wie der Posteingang reichert ein Wrapper um den Zugangsleser den Zugang an, damit
 * keine Route etwas davon wissen muss. Scheitert die Abfrage, gibt es einen Warnhinweis im Log und keinen Hinweis — nie
 * eine Fehlerseite: die Anzeige ist eine Randnotiz.
 *
 * **Der Hinweispunkt an „Verwaltung" (COPI-140)** folgt denselben Karten wie die Seiten unter Updates: er steht genau dann,
 * wenn mindestens eine Karte „Update installieren" (`betreuerVersionen`, nur mit `technik_sehen`) oder bei einem Paket
 * „Update prüfen" anbietet (`paketAngebot`, nur mit `module_installieren`, COPI-261). So zeigt er nichts an, was dort schon
 * beantragt, eingespielt oder nur per Server-Konsole möglich ist.
 */
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { hatRecht, ohneSeitenrahmen, type Zugang, type ZugangLesen } from '../auth/berechtigung.js';
import { installerZustand } from '../installer/installer-speicher.js';
import { paketStaendeLesen } from '../installer/quelle-stand-speicher.js';
import { paketAngebot } from './modul-updates.js';
import { instanzLesen } from './instanz-speicher.js';
import { betreuerVersionenLesen, updateZielAus } from './versionen-speicher.js';
import { betreuerVersionen, cockpitZielUeberholt, VERSIONS_WACHE } from './versionen.js';

interface Meldung {
  warn(objekt: { grund: string }, nachricht: string): void;
}

export async function updateHinweisLesen(pool: pg.Pool, zugang: Zugang, log?: Meldung): Promise<{ readonly text: string } | undefined> {
  if (zugang.angemeldet !== true || zugang.zweiterFaktorAktiv !== true || !hatRecht(zugang, 'technik_sehen')) {
    return undefined;
  }
  try {
    const [ergebnis, instanz] = await Promise.all([
      pool.query<{ status: string; text_intern: string; update_ziel: unknown }>(
        `SELECT status, text_intern, update_ziel FROM cockpit.befund WHERE wache = $1 ORDER BY id DESC LIMIT 1`,
        [VERSIONS_WACHE],
      ),
      instanzLesen(pool),
    ]);
    const zeile = ergebnis.rows[0];
    return zeile?.status === 'gelb' && !cockpitZielUeberholt(updateZielAus(zeile.update_ziel), instanz) ? { text: zeile.text_intern } : undefined;
  } catch (fehler) {
    log?.warn({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Update-Hinweis: Befund der Versions-Wache konnte nicht gelesen werden');
    return undefined;
  }
}

async function paketAngeboten(pool: pg.Pool, zugang: Zugang, jetzt: Date): Promise<boolean> {
  if (!hatRecht(zugang, 'module_installieren')) {
    return false;
  }
  const installer = await installerZustand(pool, jetzt);
  return (await paketStaendeLesen(pool)).some((stand) => paketAngebot(stand, installer));
}

/** Die Karten „Update installieren" der Betreuersicht; ohne `technik_sehen` keine. */
async function karten(pool: pg.Pool, zugang: Zugang, jetzt: Date) {
  if (!hatRecht(zugang, 'technik_sehen')) {
    return { bereiche: [], module: [] };
  }
  return betreuerVersionen(await betreuerVersionenLesen(pool, jetzt), jetzt);
}

/** Ein Lesen für den Hinweispunkt: ohne Sitzung samt zweitem Faktor nie, und ein Fehler ist nie eine Fehlerseite. */
async function punkt(zugang: Zugang, log: Meldung | undefined, lesen: () => Promise<boolean>): Promise<boolean> {
  if (zugang.angemeldet !== true || zugang.zweiterFaktorAktiv !== true) {
    return false;
  }
  try {
    return await lesen();
  } catch (fehler) {
    log?.warn({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Update-Hinweis: Versionen konnten nicht gelesen werden');
    return false;
  }
}

/** Ob im Reiter „Module" eine Karte ein Update anbietet. */
export async function modulUpdateOffen(pool: pg.Pool, zugang: Zugang, jetzt: Date, log?: Meldung): Promise<boolean> {
  return punkt(zugang, log, async () => (await karten(pool, zugang, jetzt)).module.some((modul) => modul.update !== undefined) || (await paketAngeboten(pool, zugang, jetzt)));
}

/** Ob irgendeine Karte unter Updates ein Update anbietet (COPI-140, COPI-261). */
export async function updateInstallierbarLesen(pool: pg.Pool, zugang: Zugang, jetzt: Date, log?: Meldung): Promise<boolean> {
  return punkt(zugang, log, async () => {
    const { bereiche, module } = await karten(pool, zugang, jetzt);
    return [...bereiche, ...module].some((bereich) => bereich.update !== undefined) || (await paketAngeboten(pool, zugang, jetzt));
  });
}

/** Wie `zugangLesen`, aber mit `updateVerfuegbar` und `updateInstallierbar` ergänzt (siehe Kopf). */
export function zugangLesenMitUpdateHinweis(basis: ZugangLesen, pool: pg.Pool, jetzt: () => Date = () => new Date()): ZugangLesen {
  return async (request: FastifyRequest): Promise<Zugang> => {
    const zugang = await basis(request);
    // Ein Fragment ohne Rahmen (Widget, Ereignisstrom) zeigt keine Navigation, also auch keinen Hinweis.
    if (ohneSeitenrahmen(request)) {
      return zugang;
    }
    const [hinweis, installierbar] = await Promise.all([
      updateHinweisLesen(pool, zugang, request.log),
      updateInstallierbarLesen(pool, zugang, jetzt(), request.log),
    ]);
    return {
      ...zugang,
      ...(hinweis === undefined ? {} : { updateVerfuegbar: hinweis }),
      ...(installierbar ? { updateInstallierbar: true } : {}),
    };
  };
}
