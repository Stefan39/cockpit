import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rechteBerechnen, type Recht, type Zugang } from '../src/auth/berechtigung.js';
import {
  sichtEigeneRolle,
  sichtGrundrolle,
  VORSCHAU_COOKIE,
  VORSCHAU_COOKIE_LOESCHEN,
  VORSCHAU_DAUER_MS,
  vorschauCookieBauen,
  vorschauCookieKopf,
  vorschauCookieLesen,
  vorschauGrundrollen,
  vorschauWertAusKopf,
  vorschauZielErlaubt,
  vorschauZugang,
  zielAusText,
  zielAlsText,
  type VorschauZiel,
} from '../src/auth/vorschau.js';
import { modulZugriffErlaubt } from '../src/module/sichtbarkeit.js';
import { buildApp } from '../src/server/app.js';
import { navigationFuerZugang } from '../src/server/navigation.js';

const GEHEIMNIS = 'ein-geheimnis-fuer-den-test-mit-genug-laenge';
const JETZT = new Date('2026-12-16T10:00:00Z');
const MINUTE = 60_000;
const ADMIN_ZIEL: VorschauZiel = { art: 'grundrolle', rolle: 'betriebs_admin' };

function zugangMit(rolle: 'betreuer' | 'betriebs_admin' | 'betrieb_mitarbeiter', zusatz: Partial<Zugang> = {}): Zugang {
  return {
    angemeldet: true,
    rolle,
    zweiterFaktorAktiv: true,
    benutzerId: 'konto-1',
    rechte: rechteBerechnen({ rolle, zweiterFaktorAktiv: true, betreiberInstanz: false }),
    ...zusatz,
  };
}

describe('Vorschau-Cookie', () => {
  it('gilt für dasselbe Konto innerhalb der Stunde und nennt das Ziel', () => {
    const wert = vorschauCookieBauen(ADMIN_ZIEL, 'konto-1', GEHEIMNIS, JETZT);

    expect(vorschauCookieLesen(wert, 'konto-1', GEHEIMNIS, new Date(JETZT.getTime() + 59 * MINUTE))).toEqual(ADMIN_ZIEL);
    expect(vorschauCookieLesen(vorschauCookieBauen({ art: 'eigene', rolleId: 12 }, 'konto-1', GEHEIMNIS, JETZT), 'konto-1', GEHEIMNIS, JETZT)).toEqual({ art: 'eigene', rolleId: 12 });
  });

  it('gilt nicht für das Cookie eines anderen Kontos', () => {
    const wert = vorschauCookieBauen(ADMIN_ZIEL, 'konto-1', GEHEIMNIS, JETZT);

    expect(vorschauCookieLesen(wert, 'konto-2', GEHEIMNIS, JETZT)).toBeUndefined();
  });

  it('gilt nicht, wenn es abgelaufen ist', () => {
    const wert = vorschauCookieBauen(ADMIN_ZIEL, 'konto-1', GEHEIMNIS, JETZT);

    expect(vorschauCookieLesen(wert, 'konto-1', GEHEIMNIS, new Date(JETZT.getTime() + VORSCHAU_DAUER_MS))).toBeUndefined();
    expect(vorschauCookieLesen(wert, 'konto-1', GEHEIMNIS, new Date(JETZT.getTime() + 61 * MINUTE))).toBeUndefined();
  });

  it('gilt nicht mit anderem Geheimnis, verändertem Ziel, verlängertem Ablauf oder Unsinn', () => {
    const wert = vorschauCookieBauen({ art: 'grundrolle', rolle: 'betrieb_mitarbeiter' }, 'konto-1', GEHEIMNIS, JETZT);
    const [, bis, token] = wert.split('.');

    expect(vorschauCookieLesen(wert, 'konto-1', 'ein-anderes-geheimnis-mit-genug-laenge', JETZT)).toBeUndefined();
    expect(vorschauCookieLesen(`grundrolle:betriebs_admin.${bis}.${token}`, 'konto-1', GEHEIMNIS, JETZT)).toBeUndefined();
    expect(vorschauCookieLesen(`grundrolle:betrieb_mitarbeiter.${String(Number(bis) + 3 * VORSCHAU_DAUER_MS)}.${token}`, 'konto-1', GEHEIMNIS, JETZT)).toBeUndefined();
    for (const unsinn of [undefined, '', 'x', 'a.b', 'a.b.c.d', 'grundrolle:betreuer.1.2']) {
      expect(vorschauCookieLesen(unsinn, 'konto-1', GEHEIMNIS, JETZT)).toBeUndefined();
    }
  });

  it('setzt einen host-only Cookie-Kopf mit Secure, HttpOnly, Lax und einer Stunde', () => {
    const kopf = vorschauCookieKopf('wert');

    expect(kopf).toBe(`${VORSCHAU_COOKIE}=wert; Max-Age=3600; Path=/; HttpOnly; Secure; SameSite=Lax`);
    expect(VORSCHAU_COOKIE.startsWith('__Host-')).toBe(true);
    expect(VORSCHAU_COOKIE_LOESCHEN).toContain('Max-Age=0');
  });

  it('liest den Wert aus dem Cookie-Kopf der Anfrage', () => {
    expect(vorschauWertAusKopf(`a=b; ${VORSCHAU_COOKIE}=xyz; c=d`)).toBe('xyz');
    expect(vorschauWertAusKopf('a=b')).toBeUndefined();
    expect(vorschauWertAusKopf(undefined)).toBeUndefined();
  });
});

describe('Ziel', () => {
  it('geht als Text hin und zurück, und Betreuer ist nie ein Ziel', () => {
    for (const ziel of [ADMIN_ZIEL, { art: 'eigene', rolleId: 7 } as const]) {
      expect(zielAusText(zielAlsText(ziel))).toEqual(ziel);
    }
    for (const unsinn of ['grundrolle:betreuer', 'eigene:', 'eigene:-1', 'eigene:1e3', 42, undefined]) {
      expect(zielAusText(unsinn)).toBeUndefined();
    }
  });

  it('erlaubt Grundrollen höchstens auf der Stufe der Person und nur mit rollen_verwalten', () => {
    const admin = zugangMit('betriebs_admin');
    const mitarbeiter = zugangMit('betrieb_mitarbeiter');

    expect(vorschauZielErlaubt(admin, ADMIN_ZIEL, [])).toBe(true);
    expect(vorschauZielErlaubt(admin, { art: 'grundrolle', rolle: 'betrieb_mitarbeiter' }, [])).toBe(true);
    expect(vorschauZielErlaubt(mitarbeiter, ADMIN_ZIEL, [])).toBe(false);
    expect(vorschauZielErlaubt(zugangMit('betriebs_admin', { rechte: new Set<Recht>(['chat_nutzen']) }), ADMIN_ZIEL, [])).toBe(false);
  });

  it('erlaubt eine eigene Rolle nur, wenn es sie gibt', () => {
    const betreuer = zugangMit('betreuer', { betreiberInstanz: true, rechte: rechteBerechnen({ rolle: 'betreuer', zweiterFaktorAktiv: true, betreiberInstanz: true }) });
    const rolle = { id: 4, name: 'Vertrieb', rechte: [], module: [] };

    expect(vorschauZielErlaubt(zugangMit('betreuer'), { art: 'eigene', rolleId: 4 }, [rolle])).toBe(false);

    expect(vorschauZielErlaubt(betreuer, { art: 'eigene', rolleId: 4 }, [rolle])).toBe(true);
    expect(vorschauZielErlaubt(betreuer, { art: 'eigene', rolleId: 5 }, [rolle])).toBe(false);
  });

  it('bietet einem Betriebs-Admin nur Admin und Mitarbeiter, einem Mitarbeiter nichts', () => {
    expect(vorschauGrundrollen(zugangMit('betriebs_admin')).map((eintrag) => eintrag.wert)).toEqual(['grundrolle:betriebs_admin', 'grundrolle:betrieb_mitarbeiter']);
    expect(vorschauGrundrollen(zugangMit('betrieb_mitarbeiter'))).toEqual([]);
  });
});

describe('vorschauZugang', () => {
  it('zeigt als Mitarbeiter keine Verwaltung', () => {
    const admin = zugangMit('betriebs_admin');
    const ansicht = vorschauZugang(admin, sichtGrundrolle('betrieb_mitarbeiter'), new Set());

    expect(ansicht.rolle).toBe('betrieb_mitarbeiter');
    expect([...(ansicht.rechte ?? [])]).toEqual(['chat_nutzen']);
    expect(ansicht.vorschau).toEqual({ name: 'Mitarbeiter', rolle: 'betrieb_mitarbeiter' });
    expect(navigationFuerZugang('dashboard', ansicht).verwaltung).toBeUndefined();
    expect(navigationFuerZugang('dashboard', admin).verwaltung).toBeDefined();
  });

  it('gibt nie mehr Rechte, als die Person selbst hat', () => {
    const eingeschraenkt = zugangMit('betriebs_admin', { rechte: new Set<Recht>(['chat_nutzen', 'rollen_verwalten']) });
    const ansicht = vorschauZugang(eingeschraenkt, sichtGrundrolle('betriebs_admin'), new Set());

    expect([...(ansicht.rechte ?? [])].sort()).toEqual(['chat_nutzen', 'rollen_verwalten']);
  });

  it('lässt einen Betreuer Betreuer bleiben und gibt ihm keine eigenen Module', () => {
    const betreuer = zugangMit('betreuer');
    const sicht = sichtEigeneRolle({ id: 1, name: 'Vertrieb', rechte: ['einladen'], module: ['fachtest'] });
    const ansicht = vorschauZugang(betreuer, sicht, new Set(['fachtest']));

    expect(ansicht.rolle).toBe('betreuer');
    expect([...(ansicht.eigeneModule ?? [])]).toEqual([]);
    expect(ansicht.vorschau).toEqual({ name: 'Vertrieb', rolle: 'betrieb_mitarbeiter' });
  });

  it('gibt einer Person ohne Betreuer-Rolle die Module der Rolle nur, wenn sie sie selbst sieht', () => {
    const admin = zugangMit('betriebs_admin');
    const sicht = sichtEigeneRolle({ id: 1, name: 'Vertrieb', rechte: ['einladen', 'rohbefunde_sehen'], module: ['sichtbar', 'fremd'] });
    const ansicht = vorschauZugang(admin, sicht, new Set(['sichtbar']));

    expect([...(ansicht.eigeneModule ?? [])]).toEqual(['sichtbar']);
    expect(ansicht.rolle).toBe('betrieb_mitarbeiter');
    expect(ansicht.rechte?.has('einladen')).toBe(true);
    expect(ansicht.rechte?.has('rohbefunde_sehen')).toBe(false);
  });
});

describe('Modulgrenze', () => {
  const nurMitarbeiter = { kennung: 'nurma', block: { rollen: ['betrieb_mitarbeiter'], art: 'fach' }, betreuerZugriff: 'aus' } as unknown as Parameters<typeof modulZugriffErlaubt>[1];

  it('verbirgt in der Ansicht ein Modul, das die Person selbst nicht sieht, auch wenn die Rolle es nennt', () => {
    const admin = zugangMit('betriebs_admin');
    const ansicht = vorschauZugang(admin, sichtGrundrolle('betrieb_mitarbeiter'), new Set());

    expect(modulZugriffErlaubt(ansicht, nurMitarbeiter)).toBe(false);
    expect(modulZugriffErlaubt({ ...ansicht, modulGrenze: new Set(['nurma']) }, nurMitarbeiter)).toBe(true);
    expect(modulZugriffErlaubt(zugangMit('betrieb_mitarbeiter'), nurMitarbeiter)).toBe(true);
  });
});

describe('Band', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = buildApp({ nodeEnv: 'test' });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  const nav = (vorschau: boolean) => navigationFuerZugang('verwaltung', zugangMit('betriebs_admin', vorschau ? { vorschau: { name: 'Mitarbeiter', rolle: 'betrieb_mitarbeiter' } } : {}));

  it('steht in der Vorschau auf der Seite, mit dem Knopf Beenden als POST', async () => {
    const html = await app.render('verwaltung-system-rollen.eta', { titel: 'Rollen', nav: nav(true), rollen: [], grundrollen: [] });

    expect(html).toContain('Ansicht als <strong>Mitarbeiter</strong>');
    expect(html).toMatch(/<form method="post" action="\/vorschau\/beenden">/);
    expect(html).toContain('Beenden');
  });

  it('fehlt ohne Vorschau', async () => {
    const html = await app.render('verwaltung-system-rollen.eta', { titel: 'Rollen', nav: nav(false), rollen: [], grundrollen: [] });

    expect(html).not.toContain('/vorschau/beenden');
  });

  it('bietet Ansehen als je Grundrolle und je eigene Rolle an', async () => {
    const html = await app.render('verwaltung-system-rollen.eta', {
      titel: 'Rollen',
      nav: nav(false),
      rollen: [{ id: 3, name: 'Vertrieb', rechte: 1, module: 0 }],
      grundrollen: [{ wert: 'grundrolle:betrieb_mitarbeiter', name: 'Mitarbeiter' }],
    });

    expect(html).toContain('name="ziel" value="eigene:3"');
    expect(html).toContain('name="ziel" value="grundrolle:betrieb_mitarbeiter"');
  });
});
