import type { FastifyInstance } from 'fastify';

/**
 * „Mehr" gibt es seit der Seitennavigation (COPI-259) nicht mehr; die Adresse bleibt für alte Lesezeichen und führt
 * zur Verwaltung. Ob das Konto sie sehen darf, entscheidet dort deren Route, nicht diese Weiterleitung.
 */
export function registerMehrRoute(app: FastifyInstance): void {
  app.get('/mehr', (_request, reply) => reply.redirect('/verwaltung', 303));
}
