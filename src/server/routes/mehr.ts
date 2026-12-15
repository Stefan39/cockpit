import type { FastifyInstance } from 'fastify';
import type { ZugangLesen } from '../../auth/berechtigung.js';
import { verwaltungSichtbar } from '../navigation.js';

/**
 * „Mehr" gibt es seit der Seitennavigation (COPI-259) nicht mehr; die Adresse bleibt für alte Lesezeichen und führt
 * zur Verwaltung. Ein Konto ohne jedes Verwaltungsrecht (der Mitarbeiter) bekäme dort die 404: es geht zum Dashboard.
 */
export function registerMehrRoute(app: FastifyInstance, zugangLesen: ZugangLesen | undefined): void {
  app.get('/mehr', async (request, reply) => {
    const zugang = zugangLesen ? await zugangLesen(request) : undefined;
    return reply.redirect(verwaltungSichtbar(zugang) ? '/verwaltung' : '/', 303);
  });
}
