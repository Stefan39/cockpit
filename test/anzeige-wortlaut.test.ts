/**
 * Kleine Anzeigefehler der Vorlagen (COPI-280): Einzahl, Überschrift der Prüfungen und der Hinweis zu Push.
 */
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server/app.js';
import { navigationFuerZugang } from '../src/server/navigation.js';

describe('Anzeige (COPI-280)', () => {
  let app: FastifyInstance;
  const nav = navigationFuerZugang('verwaltung', undefined, '/verwaltung');

  beforeAll(async () => {
    app = buildApp({ nodeEnv: 'test' });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    [1, '1 Widget<'],
    [2, '2 Widgets<'],
  ])('zählt %i im Dashboard einer Rolle richtig', async (widgets, erwartet) => {
    const rollen = [{ wert: 'betrieb_mitarbeiter', name: 'Mitarbeiter', dashboard: { titel: 'Start', href: '/dashboard/1/bearbeiten', widgets } }];

    expect(await app.render('verwaltung-dashboards.eta', { titel: 'Dashboards', nav, rollen })).toContain(erwartet);
  });

  it.each([
    [1, '1 Ersatzcode übrig'],
    [8, '8 Ersatzcodes übrig'],
  ])('zählt %i Ersatzcodes unter „Mein Konto“ richtig', async (ersatzcodes, erwartet) => {
    const sicherheit = { plakette: '1 Passkey', passkeys: 'iPhone', totp: 'eingerichtet', ersatzcodes };

    expect(await app.render('partials/einstellungen/sicherheit.eta', { sicherheit })).toContain(erwartet);
  });

  it('überschreibt die Kacheln der Startseite mit „Prüfungen“', async () => {
    const kacheln = [{ name: 'Lager', farbe: 'gruen', satz: 'Alles läuft.', geprueft: 'heute' }];

    const html = await app.render('uebersicht.eta', { titel: 'Übersicht', nav, sicht: 'kunde', kacheln });

    expect(html).toContain('<h2 id="agenten">Prüfungen</h2>');
  });

  const wege = (pushMoeglich: boolean, pushSchalter = true) =>
    app.render('partials/einstellungen/wege.eta', {
      wege: { zeilen: [{ schluessel: 'kern.a', name: 'Test', mail: 'waehlbar', mailAn: false, pushAn: false }], mailMoeglich: true, pushMoeglich, pushSchalter },
    });

  it('sagt ohne eingerichtetes Push nur, dass es nicht eingerichtet ist', async () => {
    const html = await wege(false);

    expect(html).toContain('Push ist in diesem Cockpit nicht eingerichtet.');
    expect(html).not.toContain('Damit Push ankommt');
  });

  it('sagt mit eingerichtetem Push, wo man es je Gerät einschaltet', async () => {
    const html = await wege(true);

    expect(html).toContain('Damit Push ankommt, schalten Sie ihn oben unter „Benachrichtigungen“ auf jedem Gerät ein.');
    expect(html).not.toContain('nicht eingerichtet');
  });

  it('verweist nicht nach oben, wenn es dort für die Person nichts einzuschalten gibt', async () => {
    const html = await wege(true, false);

    expect(html).not.toContain('Damit Push ankommt');
    expect(html).not.toContain('nicht eingerichtet');
  });
});
