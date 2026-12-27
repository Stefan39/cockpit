/**
 * Fehlerseiten statt JSON (COPI-280): wer `text/html` annimmt, bekommt außerhalb von `/intern`, `/api` und `/pipeline` eine Seite ohne
 * Navigation; alle anderen (Agenten, `fetch`) dieselbe Antwort wie bisher. Eine Seite nennt nie den Grund, er steht nur im
 * Log. Die 404 ist die neutrale (`nichtGefunden`): sie sagt nicht, ob die Seite fehlt oder das Recht.
 */
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { htmlSenden } from '../auth/antwort.js';
import type { ZugangLesen } from '../auth/berechtigung.js';
import './fastify-render.js';
import { urlOhneToken } from './logging.js';
import { nichtGefunden } from './routes/neutral.js';
import { SICHERHEITS_KOPF } from './sicherheit.js';
import { VORSCHAU_BEENDEN_PFAD } from './vorschau-pfad.js';

const OHNE_SEITE = /^\/(intern|api|pipeline)(\/|$)/;

const TEXT_ABGEWIESEN = 'Die Anfrage wurde nicht ausgeführt. Laden Sie die Seite neu und versuchen Sie es noch einmal.';

interface Seite {
  readonly titel: string;
  readonly text: string;
  readonly beenden?: string;
}

const ABGEWIESEN: Seite = { titel: 'Nicht ausgeführt', text: TEXT_ABGEWIESEN };
const IN_DER_ANSICHT: Seite = { titel: 'Nicht ausgeführt', text: 'In dieser Ansicht lässt sich nichts ändern.', beenden: VORSCHAU_BEENDEN_PFAD };
const GESCHEITERT: Seite = {
  titel: 'Fehler',
  text: 'Da ist etwas schiefgegangen. Versuchen Sie es in ein paar Minuten noch einmal. Bleibt es dabei, geben Sie Ihrem Betreuer Bescheid.',
};

/** Ob die Anfrage eine Seite bekommt. */
export function htmlErwartet(request: FastifyRequest): boolean {
  return !OHNE_SEITE.test(request.url.split('?', 1)[0] ?? '') && (request.headers.accept ?? '').includes('text/html');
}

async function seiteSenden(app: FastifyInstance, reply: FastifyReply, status: number, seite: Seite): Promise<void> {
  let html: string;
  try {
    html = await app.render('fehler.eta', { ...seite });
  } catch (fehler) {
    reply.log.error({ err: fehler }, 'Fehlerseite: Vorlage nicht darstellbar');
    html = `<!doctype html><html lang="de"><meta charset="utf-8"><title>${seite.titel} · Cockpit</title><h1>${seite.titel}</h1><p>${seite.text}</p></html>`;
  }
  reply.header('cache-control', 'no-store');
  await htmlSenden(reply, html, status);
}

/** Seite oder, ohne `text/html`, das JSON wie bisher: `{ fehler: code }`, bei 404 Fastifys eigene Antwort. */
export async function fehlerseiteSenden(app: FastifyInstance, request: FastifyRequest, reply: FastifyReply, status: 403 | 404 | 500, code: string): Promise<void> {
  if (!htmlErwartet(request)) {
    if (status === 404) {
      await reply.code(404).send({ message: `Route ${request.method}:${request.url} not found`, error: 'Not Found', statusCode: 404 });
      return;
    }
    await reply.code(status).header('cache-control', 'no-store').send({ fehler: code });
    return;
  }
  if (status === 404) {
    await nichtGefunden(app, reply);
    return;
  }
  await seiteSenden(app, reply, status, status === 500 ? GESCHEITERT : code === 'vorschau' ? IN_DER_ANSICHT : ABGEWIESEN);
}

/** Die Herkunfts-Abweisung der Formulare, die ohne Seite nur den Status senden. */
export async function formularAbweisen(app: FastifyInstance, request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  if (htmlErwartet(request)) {
    await fehlerseiteSenden(app, request, reply, 403, 'herkunft');
    return reply;
  }
  return reply.code(403).header('cache-control', 'no-store').send();
}

function zahlAus(fehler: unknown, feld: 'statusCode' | 'status'): number | undefined {
  const wert: unknown = typeof fehler === 'object' && fehler !== null ? (fehler as Record<string, unknown>)[feld] : undefined;
  return typeof wert === 'number' && wert >= 400 && wert <= 599 ? wert : undefined;
}

/** Der Status, den auch Fastifys eigener Handler senden würde. */
function fehlerStatus(fehler: unknown, reply: FastifyReply): number {
  return zahlAus(fehler, 'statusCode') ?? zahlAus(fehler, 'status') ?? (reply.statusCode >= 400 ? reply.statusCode : 500);
}

/** Header, die die Seite selbst setzt: die eines Fehlers ändern sie nicht. */
const EIGENE_KOEPFE: ReadonlySet<string> = new Set(['content-type', 'content-length', 'cache-control', ...Object.keys(SICHERHEITS_KOPF)]);

/** Die Header am Fehler (etwa `retry-after`), wie Fastifys eigener Handler sie übernimmt. */
function fehlerKoepfeSetzen(fehler: unknown, reply: FastifyReply): void {
  const koepfe = (fehler as { headers?: Record<string, string> } | null | undefined)?.headers;
  for (const [name, wert] of Object.entries(koepfe ?? {})) {
    if (!EIGENE_KOEPFE.has(name.toLowerCase())) {
      reply.header(name, wert);
    }
  }
}

/**
 * Die Handler der Anwendung für unbekannte Adressen und Fehler. Plugins mit eigenen Handlern (`/intern`, `/pipeline`) behalten
 * ihre; Geworfenes unter `/pipeline` landet hier und bleibt über `OHNE_SEITE` beim JSON. `zugangLesen` liest vor der 404 die
 * Wahl hell/dunkel, damit sie der 404 einer Seite gleicht.
 */
export function registriereFehlerseiten(app: FastifyInstance, zugangLesen: ZugangLesen): void {
  app.setErrorHandler(async (fehler, request, reply) => {
    // Ohne Seite bleibt es bei Fastifys Antwort und Log: `send` mit dem Fehler reicht ihn an den Standard weiter.
    if (!htmlErwartet(request)) {
      return reply.send(fehler);
    }
    const status = fehlerStatus(fehler, reply);
    request.log[status >= 500 ? 'error' : 'info']({ err: fehler }, 'Fehler bei der Bearbeitung');
    fehlerKoepfeSetzen(fehler, reply);
    if (status === 404) {
      await nichtGefunden(app, reply);
    } else {
      await seiteSenden(app, reply, status, status >= 500 ? GESCHEITERT : ABGEWIESEN);
    }
    return reply;
  });

  app.setNotFoundHandler(async (request, reply) => {
    request.log.info(`Route ${request.method}:${urlOhneToken(request.url)} not found`);
    if (htmlErwartet(request)) {
      await zugangLesen(request).catch(() => undefined);
    }
    await fehlerseiteSenden(app, request, reply, 404, 'nicht_gefunden');
    return reply;
  });
}

/** Unbrauchbare Adressen erreichen keinen Handler und keinen Haken (`frameworkErrors`): Status wie bisher, Seite oder JSON. */
export function adressFehlerSenden(fehler: FastifyError, request: FastifyRequest, reply: FastifyReply): void {
  const status = fehler.statusCode ?? 400;
  if (!htmlErwartet(request)) {
    void reply.code(status).header('content-type', 'application/json').send(JSON.stringify({ error: 'Bad Request', code: fehler.code, message: fehler.message, statusCode: status }));
    return;
  }
  void reply.headers(SICHERHEITS_KOPF);
  void seiteSenden(request.server, reply, status, ABGEWIESEN);
}
