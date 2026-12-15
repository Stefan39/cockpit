/**
 * Das Block-Feld `navigation: haupt` (COPI-121), der Zielpfad der Posteingang-Einträge und das Markup eines Moduls in der
 * Seitennavigation (COPI-259): sein Eintrag steht in seiner Gruppe, mit der Zahl seines Postfachs. Die Regeln der Navigation
 * selbst prüft `navigation.test.ts`.
 */
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Zugang } from '../src/auth/berechtigung.js';
import { inHauptnavigation, modulBlockPruefen } from '../src/module/block.js';
import { posteingangZielPfad } from '../src/posteingang/posteingang.js';
import { buildApp } from '../src/server/app.js';

const BLOCK = {
  kennung: 'akquise',
  menuename: 'Akquise',
  ansicht: 'liste-detail',
  view: 'v_modul_akquise',
  spalten: [{ name: 'titel', label: 'Titel' }],
  rollen: ['betreuer'],
  eingriffe: [],
};

describe('Block-Feld navigation (COPI-121)', () => {
  it('nimmt „haupt" an; ohne Feld bleibt das Modul nur unter „Module"', () => {
    const mit = modulBlockPruefen({ ...BLOCK, navigation: 'haupt' });
    const ohne = modulBlockPruefen(BLOCK);

    expect(mit.ok && inHauptnavigation(mit.block)).toBe(true);
    expect(ohne.ok && inHauptnavigation(ohne.block)).toBe(false);
  });

  it.each(['Haupt', 'seite', '', true])('lehnt den Wert %j ab', (wert) => {
    const ergebnis = modulBlockPruefen({ ...BLOCK, navigation: wert });

    expect(ergebnis.ok).toBe(false);
    expect(ergebnis.ok ? '' : ergebnis.grund).toContain('navigation');
  });
});

describe('posteingangZielPfad', () => {
  it('führt ins Postfach unter „Nachrichten", bei einem angehefteten Modul auf seine eigene Detailseite', () => {
    expect(posteingangZielPfad('kommunikation', 'a/b', false)).toBe('/module/kommunikation/a%2Fb?von=nachrichten');
    expect(posteingangZielPfad('akquise', 'a/b', true)).toBe('/module/akquise/a%2Fb');
  });
});

describe('Ein Modul in der Seitennavigation (Markup)', () => {
  let app: FastifyInstance;
  const zugang: Zugang = {
    angemeldet: true,
    rolle: 'betreuer',
    zweiterFaktorAktiv: true,
    benutzerId: 'konto-1',
    navigation: {
      gruppen: [
        {
          kennung: 'vertrieb',
          name: 'Vertrieb',
          offen: true,
          eintraege: [{ schluessel: 'akquise.start', modul: 'akquise', gruppe: { kennung: 'vertrieb', name: 'Vertrieb' }, text: 'Akquise', pfad: '/module/akquise', badge: true }],
        },
      ],
    },
    posteingang: { gesamt: 3, zahlen: { freigabe: 0, chat: 0, postfach: 3, meldung: 0 }, eintraege: [], postfaecher: { akquise: 3 } },
  };

  beforeAll(async () => {
    app = buildApp({ nodeEnv: 'test' }, { sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }), zugangLesen: () => Promise.resolve(zugang) });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('setzt „Akquise" mit der Zahl seines Postfachs in die Gruppe „Vertrieb"', async () => {
    const antwort = await app.inject({ method: 'GET', url: '/' });
    const nav = /<nav class="hauptnav" aria-label="Hauptnavigation">([^]*?)<\/nav>/.exec(antwort.body)?.[1] ?? '';

    expect(antwort.statusCode).toBe(200);
    expect(nav).toMatch(/<details class="navgruppe" data-merken="nav-vertrieb" open>\s*<summary[^>]*><span>Vertrieb<\/span>/);
    expect(nav).toMatch(/<a href="\/module\/akquise" class="hauptnav-eintrag"><span>Akquise<\/span><span class="hauptnav-zahl"><span aria-hidden="true">3<\/span>/);
  });
});
