import type { FastifyBaseLogger } from 'fastify';

/**
 * Führt eine Speicher-Arbeit aus. `undefined`: sie ist gescheitert; im Log steht nur die Meldung, nach außen antwortet die
 * Route mit ihrem festen Satz.
 */
export async function speichernVersuchen<T>(log: FastifyBaseLogger, meldung: string, arbeit: () => Promise<T>): Promise<T | undefined> {
  try {
    return await arbeit();
  } catch (fehler) {
    log.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, meldung);
    return undefined;
  }
}
