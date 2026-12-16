/**
 * Der neutrale Erweiterungspunkt des Kerns (COPI-193): Navigation (Gruppe „Erweiterungen", COPI-259), Recht und neutrale 404,
 * Tor (Umleitung), nur GET/HEAD, gesperrte Pfade. Läuft ohne Datenbank.
 */
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { OHNE_ZUGANG, ROLLE_BETREUER, type Rolle, type Zugang, type ZugangLesen } from '../src/auth/berechtigung.js';
import type { SitzungLesen } from '../src/auth/zwei-faktor-tor.js';
import { buildApp } from '../src/server/app.js';
import { type Erweiterung, zugangLesenMitErweiterungen } from '../src/server/erweiterungen.js';
import { NAV_EINSTELLUNGEN_LEER, navGruppenBilden } from '../src/module/manifest/navigation-gruppen.js';
import { navigationFuerZugang, type Navigation } from '../src/server/navigation.js';

/** Der Test steuert Sitzung und Rolle über Kopfzeilen: `x-zustand` (anonym | ohneFaktor | mitFaktor), `x-rolle`. */
const sitzungLesen: SitzungLesen = (request) => {
  const zustand = request.headers['x-zustand'] ?? 'mitFaktor';
  return Promise.resolve({ sitzungVorhanden: zustand !== 'anonym', zweiterFaktorAktiv: zustand === 'mitFaktor' });
};

const zugangLesen: ZugangLesen = (request) => {
  if (request.headers['x-zustand'] === 'anonym') {
    return Promise.resolve(OHNE_ZUGANG);
  }
  const zugang: Zugang = {
    angemeldet: true,
    rolle: (request.headers['x-rolle'] ?? ROLLE_BETREUER) as Rolle,
    zweiterFaktorAktiv: request.headers['x-zustand'] !== 'ohneFaktor',
    benutzerId: 'konto-1',
  };
  return Promise.resolve(zugang);
};

const SEITE: Erweiterung['plugin'] = async (kapsel, kontext) => {
  kapsel.get('/ansicht', async (request, reply) => {
    const zugang = await kontext.zugangLesen(request);
    const mitGruppen: Zugang = { ...zugang, navigation: { gruppen: navGruppenBilden([], zugang.erweiterungen ?? [], NAV_EINSTELLUNGEN_LEER) } };
    const nav = navigationFuerZugang('modul', mitGruppen, request.url);
    const html = await kapsel.render('zeitplan.eta', { titel: 'Ansicht', nav, zeitplan: { stand: undefined, gruppen: [] } });
    return reply.type('text/html; charset=utf-8').send(html);
  });
};

const TEST_ERWEITERUNG: Erweiterung = {
  kennung: 'test',
  recht: 'update_beantragen',
  navigation: { text: 'Testansicht', href: '/ansicht' },
  plugin: SEITE,
};

function plugin(registrieren: (kapsel: Parameters<Erweiterung['plugin']>[0]) => void): Erweiterung['plugin'] {
  return async (kapsel) => {
    registrieren(kapsel);
  };
}

describe('Erweiterungen', () => {
  let app: FastifyInstance | undefined;
  const routen: string[] = [];

  async function starten(erweiterungen?: readonly Erweiterung[]): Promise<FastifyInstance> {
    app = buildApp(
      { nodeEnv: 'test' },
      { sitzungLesen, zugangLesen, routenSammler: (route) => routen.push(`${String(route.method)} ${route.url}`), ...(erweiterungen ? { erweiterungen } : {}) },
    );
    await app.ready();
    return app;
  }

  afterEach(async () => {
    routen.length = 0;
    await app?.close();
    app = undefined;
  });

  const holen = (instanz: FastifyInstance, url: string, kopf: Record<string, string> = {}) => instanz.inject({ method: 'GET', url, headers: kopf });

  describe('Navigation', () => {
    /** Der Zugang, wie ihn der Kern für eine Seite liest: mit den Einträgen der Erweiterungen und den daraus gebildeten Gruppen. */
    async function zugangMit(erweiterungen: readonly Erweiterung[], rolle: Rolle): Promise<Zugang> {
      const anfrage = { headers: { 'x-rolle': rolle } } as unknown as Parameters<ZugangLesen>[0];
      const zugang = await zugangLesenMitErweiterungen(zugangLesen, erweiterungen)(anfrage);
      return { ...zugang, navigation: { gruppen: navGruppenBilden([], zugang.erweiterungen ?? [], NAV_EINSTELLUNGEN_LEER) } };
    }
    const eintraege = (nav: Navigation) => nav.gruppen.flatMap((gruppe) => gruppe.eintraege.map((eintrag) => ({ gruppe: gruppe.name, text: eintrag.text, href: eintrag.href, aktuell: eintrag.aktuell })));

    it('legt den Eintrag in die Gruppe „Erweiterungen" und markiert ihn auf der Seite der Erweiterung', async () => {
      const zugang = await zugangMit([TEST_ERWEITERUNG], ROLLE_BETREUER);

      expect(eintraege(navigationFuerZugang('dashboard', zugang))).toEqual([{ gruppe: 'Erweiterungen', text: 'Testansicht', href: '/ansicht', aktuell: false }]);
      expect(eintraege(navigationFuerZugang('modul', zugang, '/ansicht'))).toEqual([{ gruppe: 'Erweiterungen', text: 'Testansicht', href: '/ansicht', aktuell: true }]);
    });

    it('gibt die gewünschte Gruppe der Erweiterung bis in die Navigation weiter', async () => {
      const mitGruppe: Erweiterung = { ...TEST_ERWEITERUNG, navigation: { text: 'Testansicht', href: '/ansicht', gruppe: { kennung: 'pipeline', name: 'Pipeline' } } };
      const zugang = await zugangMit([mitGruppe], ROLLE_BETREUER);

      expect(eintraege(navigationFuerZugang('dashboard', zugang))).toEqual([{ gruppe: 'Pipeline', text: 'Testansicht', href: '/ansicht', aktuell: false }]);
    });

    it('zeigt ihn nur dem, der das Recht hat', async () => {
      expect(eintraege(navigationFuerZugang('dashboard', await zugangMit([TEST_ERWEITERUNG], 'betriebs_admin')))).toEqual([]);
    });

    it('liefert ohne Erweiterung und mit leerer Liste dieselbe Navigation', async () => {
      const ohne = navigationFuerZugang('dashboard', await zugangMit([], ROLLE_BETREUER));

      expect(ohne.gruppen).toEqual([]);
      expect(navigationFuerZugang('dashboard', await zugangMit([], ROLLE_BETREUER))).toEqual(ohne);
    });

    it('rendert ohne Erweiterung und mit leerer Liste dieselbe Seite', async () => {
      const ohne = await starten();
      const seiteOhne = (await holen(ohne, '/')).body;
      await app?.close();
      const leer = await starten([]);

      expect((await holen(leer, '/')).body).toBe(seiteOhne);
      expect(seiteOhne).not.toContain('Testansicht');
    });
  });

  describe('Kennung', () => {
    it.each(['Gross', 'mit.punkt', 'mit leerzeichen', '', 'a'.repeat(41)])('lässt den Start mit der Kennung „%s" scheitern', async (kennung) => {
      await expect(starten([{ ...TEST_ERWEITERUNG, kennung }])).rejects.toThrow(/Kennung/);
    });
  });

  describe('Routen und Recht', () => {
    it('legt ohne Erweiterung keine zusätzliche Route an', async () => {
      const ohne = await starten();
      const grundlage = [...routen];
      await ohne.close();
      routen.length = 0;
      await starten([]);

      expect(routen).toEqual(grundlage);
      expect(grundlage.join('\n')).not.toContain('/ansicht');
      expect((await holen(app as FastifyInstance, '/ansicht')).statusCode).toBe(404);
    });

    it('liefert die Seite dem, der das Recht hat, mit markiertem Eintrag', async () => {
      const instanz = await starten([TEST_ERWEITERUNG]);

      const antwort = await holen(instanz, '/ansicht');
      expect(antwort.statusCode).toBe(200);
      expect(antwort.body).toMatch(/<a href="\/ansicht" class="hauptnav-eintrag" aria-current="page">/);
      expect(routen).toContain('GET /ansicht');
    });

    it('antwortet ohne Recht mit der neutralen 404, wortgleich zu einer unbekannten Seite des Tors', async () => {
      const instanz = await starten([TEST_ERWEITERUNG]);

      const ohneRecht = await holen(instanz, '/ansicht', { 'x-rolle': 'betriebs_admin' });
      const neutral = await holen(instanz, '/api/auth/sign-up');
      expect(ohneRecht.statusCode).toBe(404);
      expect(ohneRecht.body).toBe(neutral.body);
    });

    it('lässt anonym zur Anmeldung und ohne zweiten Faktor zur Einrichtung umleiten wie jede geschützte Route', async () => {
      const instanz = await starten([TEST_ERWEITERUNG]);

      const anonym = await holen(instanz, '/ansicht', { 'x-zustand': 'anonym' });
      expect([anonym.statusCode, anonym.headers.location]).toEqual([303, '/anmelden']);
      const ohneFaktor = await holen(instanz, '/ansicht', { 'x-zustand': 'ohneFaktor' });
      expect([ohneFaktor.statusCode, ohneFaktor.headers.location]).toEqual([303, '/zwei-faktor']);
    });
  });

  describe('Wächter beim Start', () => {
    const mit = (...routenDef: readonly (readonly [string, string])[]): Erweiterung => ({
      kennung: 'schlecht',
      recht: 'update_beantragen',
      plugin: plugin((kapsel) => {
        for (const [methode, url] of routenDef) {
          kapsel.route({ method: methode as 'GET', url, handler: () => 'x' });
        }
      }),
    });

    async function startFehler(...liste: Erweiterung[]): Promise<string> {
      app = buildApp({ nodeEnv: 'test' }, { sitzungLesen, zugangLesen, erweiterungen: liste });
      return app.ready().then(
        () => 'gestartet',
        (fehler: unknown) => (fehler instanceof Error ? fehler.message : 'unbekannt'),
      );
    }

    it('erlaubt GET und HEAD', async () => {
      expect(await startFehler(mit(['GET', '/gut'], ['HEAD', '/gut-kopf']))).toBe('gestartet');
    });

    it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])('lässt den Start an %s scheitern', async (methode) => {
      expect(await startFehler(mit([methode, '/schlecht']))).toMatch(/nur GET und HEAD/);
    });

    it('lässt den Start an einer Route mit GET und POST scheitern', async () => {
      const gemischt: Erweiterung = {
        kennung: 'gemischt',
        recht: 'update_beantragen',
        plugin: plugin((kapsel) => {
          kapsel.route({ method: ['GET', 'POST'], url: '/gemischt', handler: () => 'x' });
        }),
      };

      expect(await startFehler(gemischt)).toMatch(/nur GET und HEAD/);
    });

    it.each([
      '/pipeline',
      '/pipeline/lauf',
      '/PIPELINE/lauf',
      '/Pipeline',
      '/intern',
      '/intern/x',
      '/INTERN',
      '/INTERN/x',
      '/%69ntern',
      '/%69ntern/x',
      '/intern%2Fx',
      '/%70ipeline/x',
      '/%49ntern/x',
      '/%50ipeline/x',
    ])('lässt den Start an %s scheitern', async (url) => {
      expect(await startFehler(mit(['GET', url]))).toMatch(/maschinellen Schnittstellen/);
    });

    it.each(['/*', '/ansicht/*', '/:bereich/x', '//intern', 'ansicht'])('lässt den Start an %s scheitern', async (url) => {
      expect(await startFehler(mit(['GET', url]))).toMatch(/Erweiterung „schlecht"/);
    });

    it('lässt den Start an einem Eintrag scheitern, dessen Ziel gesperrt ist', async () => {
      const erweiterung: Erweiterung = { ...TEST_ERWEITERUNG, navigation: { text: 'Falsch', href: '/INTERN/x' } };

      expect(await startFehler(erweiterung)).toMatch(/Ziel des Eintrags/);
    });

    it('lässt den Start an einer doppelten Kennung scheitern', async () => {
      expect(await startFehler(TEST_ERWEITERUNG, TEST_ERWEITERUNG)).toMatch(/doppelt/);
    });

    it('wirkt nur in der Kapsel: Routen des Kerns bleiben ohne Recht erreichbar', async () => {
      const instanz = await starten([TEST_ERWEITERUNG]);

      expect((await holen(instanz, '/gesund')).statusCode).toBe(200);
      expect((await holen(instanz, '/', { 'x-rolle': 'betrieb_mitarbeiter' })).statusCode).toBe(200);
    });
  });
});
