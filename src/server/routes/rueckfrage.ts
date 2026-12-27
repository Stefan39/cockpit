/**
 * Die Rückfrage vor Entfernen, Löschen und Sperren (COPI-280): `GET` fragt auf derselben Adresse, auf der `POST` handelt.
 * Die Seite ändert nichts und ersetzt keine Prüfung: Die Route prüft vorher dasselbe Recht, der `POST` prüft wie immer.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { htmlSenden } from '../../auth/antwort.js';
import type { navigationFuerZugang } from '../navigation.js';
import '../fastify-render.js';

export interface Rueckfrage {
  readonly titel: string;
  readonly nav: ReturnType<typeof navigationFuerZugang>;
  /** Zurück-Knopf und „Abbrechen“. */
  readonly zurueck: { readonly href: string; readonly ziel: string };
  readonly frage: string;
  readonly saetze: readonly string[];
  /** Die Adresse des `POST`. */
  readonly aktion: string;
  readonly knopf: string;
}

export async function rueckfrageSenden(app: FastifyInstance, reply: FastifyReply, rueckfrage: Rueckfrage): Promise<void> {
  const html = await app.render('rueckfrage.eta', { ...rueckfrage });
  await htmlSenden(reply.header('cache-control', 'no-store'), html);
}
