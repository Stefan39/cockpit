/**
 * Der untere Block der Seitenleiste (COPI-259): „Verwaltung" (nur mit einem Verwaltungsrecht) und „Mein Konto", dazu die
 * alte Adresse „Mehr", die zur Verwaltung weiterleitet. Die Regel der Einträge prüft `navigation.test.ts`; hier geht es
 * um das Markup einer echten Seite.
 */
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { buildApp } from '../src/server/app.js';

const MIT_FAKTOR = () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true });

const zugang = (rolle: Rolle): Zugang => ({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: 'konto-1', betreiberInstanz: true });

function untenListe(html: string): string {
  return /<ul class="hauptnav-liste hauptnav-unten">([^]*?)<\/ul>/.exec(html)?.[1] ?? '';
}

const links = (block: string): string[] => [...block.matchAll(/<a href="([^"]+)" class="hauptnav-eintrag"/g)].map((treffer) => treffer[1] ?? '');

describe('Verwaltung und Mein Konto in der Seitenleiste', () => {
  const apps = new Map<Rolle, FastifyInstance>();

  beforeAll(async () => {
    for (const rolle of ['betreuer', 'betrieb_mitarbeiter'] as const) {
      const app = buildApp({ nodeEnv: 'test' }, { sitzungLesen: MIT_FAKTOR, zugangLesen: () => Promise.resolve(zugang(rolle)) });
      await app.ready();
      apps.set(rolle, app);
    }
  });

  afterAll(async () => {
    await Promise.all([...apps.values()].map((app) => app.close()));
  });

  const seite = async (rolle: Rolle, url: string): Promise<string> => {
    const antwort = await apps.get(rolle)?.inject({ method: 'GET', url });
    expect(antwort?.statusCode, url).toBe(200);
    return antwort?.body ?? '';
  };

  it('führt für den Betreuer unten „Verwaltung" und „Mein Konto", ohne Markierung auf dem Dashboard', async () => {
    const unten = untenListe(await seite('betreuer', '/'));

    expect(links(unten)).toEqual(['/verwaltung', '/konto']);
    expect(unten).not.toContain('aria-current');
  });

  it('lässt dem Mitarbeiter ohne Verwaltungsrecht nur „Mein Konto"', async () => {
    expect(links(untenListe(await seite('betrieb_mitarbeiter', '/')))).toEqual(['/konto']);
  });

  it.each([
    ['/benutzer', '/verwaltung'],
    ['/konto', '/konto'],
    ['/verwaltung', '/verwaltung'],
    ['/verwaltung/system/updates', '/verwaltung'],
  ])('markiert auf %s den Eintrag %s', async (url, ziel) => {
    expect(untenListe(await seite('betreuer', url))).toContain(`<a href="${ziel}" class="hauptnav-eintrag" aria-current="page">`);
  });

  it('leitet die alte Adresse /mehr mit 303 zur Verwaltung weiter, ohne Zwischenseite', async () => {
    const antwort = await apps.get('betreuer')?.inject({ method: 'GET', url: '/mehr' });

    expect(antwort?.statusCode).toBe(303);
    expect(antwort?.headers.location).toBe('/verwaltung');
    expect(antwort?.body).toBe('');
  });
});
