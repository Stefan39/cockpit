/**
 * Die Registry einmal je Anfrage (COPI-259): Navigation, Start-Dashboard, Bereich und Widget-Katalog brauchen sie auf
 * derselben Seite mehrfach. `registryLesen` bleibt frisch je Anfrage (kein Zwischenspeicher über Anfragen hinweg); hier
 * teilt sich nur eine Anfrage das eine Lesen. Der Speicher hängt schwach an der Anfrage und verschwindet mit ihr.
 */
import type { FastifyRequest } from 'fastify';
import type { Abfrager } from '../auth/protokoll.js';
import { registryLesen, type RegistryStand } from '../module/manifest/registry.js';

const gelesen = new WeakMap<FastifyRequest, Promise<RegistryStand>>();

export function registryJeAnfrage(request: FastifyRequest, db: Abfrager): Promise<RegistryStand> {
  const vorhanden = gelesen.get(request);
  if (vorhanden !== undefined) {
    return vorhanden;
  }
  const stand = registryLesen(db);
  gelesen.set(request, stand);
  return stand;
}
