/**
 * Die Bestätigung in der Aktion (COPI-277) ohne Datenbank: was sie allein abweist, auch wenn vor ihr keine andere Prüfung
 * steht, und dass sie normale Anfragen nicht anfasst. Den Ablauf mit Sitzung und Faktor prüft `bestaetigung-aktion-datenbank.test.ts`.
 */
import { randomBytes } from 'node:crypto';
import fastifyFormbody from '@fastify/formbody';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OHNE_ZUGANG } from '../src/auth/berechtigung.js';
import { frischeBauen } from '../src/server/frische.js';
import { formular, FORMULAR_KOPF } from './hilfen.js';

const EIGENE_HERKUNFT = { host: 'cockpit.example', origin: 'https://cockpit.example' };

describe('Bestätigung in der Aktion: Kette vor der Route', () => {
  let app: FastifyInstance;
  let gelaufen: unknown[];

  beforeEach(async () => {
    gelaufen = [];
    app = Fastify();
    await app.register(fastifyFormbody);
    const frische = frischeBauen(app, {
      jetzt: () => new Date(),
      bestaetigungsSchluessel: randomBytes(32),
      zugangLesen: () => Promise.resolve(OHNE_ZUGANG),
    });
    app.post('/aktion', { preHandler: frische.kette(() => Promise.resolve(undefined)) }, (request) => {
      gelaufen.push(request.body);
      return 'gelaufen';
    });
  });

  afterEach(() => app.close());

  const senden = (felder: Record<string, string>, kopf: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/aktion', headers: { ...FORMULAR_KOPF, ...kopf }, payload: formular(felder) });

  it('lässt Anfragen ohne das Feld unverändert durch, auch mit Feldern namens „code“ und „antwort“', async () => {
    expect((await senden({ code: '1', antwort: '2' }, {})).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/aktion' })).statusCode).toBe(200);
    expect(gelaufen.map((koerper) => (koerper ? { ...koerper } : koerper))).toEqual([{ code: '1', antwort: '2' }, undefined]);
  });

  it.each([{ host: 'cockpit.example', origin: 'https://boese.example' }, { host: 'cockpit.example' }])('weist eine fremde oder fehlende Herkunft selbst ab (%#)', async (kopf) => {
    const antwort = await senden({ __bestaetigung: 'x', code: '000000' }, kopf);
    expect([antwort.statusCode, antwort.headers['cache-control'], gelaufen]).toEqual([403, 'no-store', []]);
  });

  it('schickt ohne Sitzung zur Anmeldung', async () => {
    const antwort = await senden({ __bestaetigung: 'x', code: '000000' }, EIGENE_HERKUNFT);
    expect([antwort.statusCode, antwort.headers.location, antwort.headers['cache-control'], gelaufen]).toEqual([303, '/anmelden', 'no-store', []]);
  });
});
