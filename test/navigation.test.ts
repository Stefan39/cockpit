/**
 * Die Seitennavigation (COPI-259): „Dashboard", die Gruppen aus der Registry, unten „Verwaltung" und „Mein Konto".
 * Keine Einträge „Nachrichten", „Meldungen", „Mehr", „Einladen" mehr. Das Markup prüfen `layout.test.ts` und
 * `verwaltungsnav.test.ts`, die Gruppen selbst `navigation-gruppen.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { OHNE_ZUGANG, type Rolle, type Zugang } from '../src/auth/berechtigung.js';
import type { NavGruppe } from '../src/module/manifest/navigation-gruppen.js';
import { navigationFuerZugang, type Navigation, type NavSeite } from '../src/server/navigation.js';

const eintrag = (modul: string, text: string, pfad: string, badge = false) => ({
  schluessel: `${modul}.${text}`,
  modul,
  gruppe: { kennung: 'x', name: 'X' },
  text,
  pfad,
  badge,
});

const BETRIEB: NavGruppe = {
  kennung: 'betrieb',
  name: 'Betrieb',
  offen: true,
  eintraege: [eintrag('kern', 'Agenten', '/agenten'), eintrag('kern', 'Zeitplan', '/zeitplan'), eintrag('kern', 'Freigaben', '/freigaben')],
};
const AKQUISE: NavGruppe = {
  kennung: 'akquise',
  name: 'Akquise',
  offen: false,
  eintraege: [eintrag('akquise', 'Anfragen', '/module/akquise', true), eintrag('akquise', 'Berichte', '/module/akquise/berichte')],
};

function zugang(rolle: Rolle | undefined, zusatz: Partial<Zugang> = {}): Zugang {
  return { angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: 'konto-1', navigation: { gruppen: [BETRIEB, AKQUISE] }, ...zusatz };
}

const alleEintraege = (nav: Navigation) => [nav.dashboard, ...nav.gruppen.flatMap((gruppe) => gruppe.eintraege), ...(nav.verwaltung ? [nav.verwaltung] : []), nav.konto];

describe('Aufbau', () => {
  it('führt Dashboard, die Gruppen in der Reihenfolge des Zugangs, dann Verwaltung und Mein Konto', () => {
    const nav = navigationFuerZugang('dashboard', zugang('betreuer'));

    expect(nav.dashboard).toEqual({ text: 'Dashboard', href: '/', aktuell: true, zahl: undefined });
    expect(nav.gruppen.map((gruppe) => gruppe.kennung)).toEqual(['betrieb', 'akquise']);
    expect(nav.gruppen[0]?.eintraege.map((e) => e.text)).toEqual(['Agenten', 'Zeitplan', 'Freigaben']);
    expect(nav.gruppen[1]).toMatchObject({ name: 'Akquise', offen: false });
    expect(nav.verwaltung).toMatchObject({ text: 'Verwaltung', href: '/verwaltung' });
    expect(nav.konto).toMatchObject({ text: 'Mein Konto', href: '/konto' });
  });

  it.each(['Nachrichten', 'Meldungen', 'Mehr', 'Einladen', 'Module', 'Einstellungen'])('kennt keinen Eintrag „%s"', (text) => {
    expect(alleEintraege(navigationFuerZugang('dashboard', zugang('betreuer'))).map((e) => e.text)).not.toContain(text);
  });

  it('behält ohne Gruppen Dashboard und Mein Konto', () => {
    const nav = navigationFuerZugang('dashboard', zugang('betreuer', { navigation: { gruppen: [] } }));

    expect(nav.gruppen).toEqual([]);
    expect(alleEintraege(nav).map((e) => e.text)).toEqual(['Dashboard', 'Verwaltung', 'Mein Konto']);
  });
});

describe('Verwaltung', () => {
  it.each([
    ['betreuer', true],
    ['betriebs_admin', true],
    ['betrieb_mitarbeiter', false],
  ] as const)('ist für die Rolle %s sichtbar: %s', (rolle, sichtbar) => {
    expect(navigationFuerZugang('dashboard', zugang(rolle)).verwaltung !== undefined).toBe(sichtbar);
  });

  it.each([
    ['ohne Zugangsleser (keine Anmeldung eingerichtet)', undefined],
    ['ohne Sitzung', OHNE_ZUGANG],
  ] as const)('fehlt %s, Mein Konto und Dashboard bleiben', (_name, ohne) => {
    const nav = navigationFuerZugang('dashboard', ohne);

    expect(nav.verwaltung).toBeUndefined();
    expect(nav.gruppen).toEqual([]);
    expect(nav.konto.href).toBe('/konto');
    expect(nav.abmelden).toBe(false);
    expect(nav.glocke).toBeUndefined();
  });

  it('fehlt einem Konto ohne aktiven zweiten Faktor', () => {
    expect(navigationFuerZugang('dashboard', zugang('betreuer', { zweiterFaktorAktiv: false })).verwaltung).toBeUndefined();
  });
});

describe('aktuell', () => {
  const markiert = (nav: Navigation): string[] => alleEintraege(nav).flatMap((e) => (e.aktuell ? [e.text] : []));

  it.each<[NavSeite, string, string[]]>([
    ['dashboard', '/', ['Dashboard']],
    ['dashboard', '/dashboard/0123', ['Dashboard']],
    ['dashboard', '/dashboard/0123/bearbeiten', ['Dashboard']],
    ['verwaltung', '/verwaltung/system/dashboards', ['Verwaltung']],
    ['modul', '/dashboardx', []],
    ['betrieb', '/agenten', ['Agenten']],
    ['betrieb', '/agenten/0123?bereich=mails', ['Agenten']],
    ['betrieb', '/freigaben', ['Freigaben']],
    ['modul', '/module/akquise', ['Anfragen']],
    ['modul', '/module/akquise/zeile-7', ['Anfragen']],
    ['modul', '/module/akquise/berichte', ['Berichte']],
    ['modul', '/module/akquise/berichte/q3', ['Berichte']],
    ['verwaltung', '/verwaltung', ['Verwaltung']],
    ['verwaltung', '/benutzer/konto-7', ['Verwaltung']],
    ['konto', '/konto', ['Mein Konto']],
    ['konto', '/sicherheit/passkey', ['Mein Konto']],
    ['chat', '/chat/team', []],
    ['meldungen', '/meldungen', []],
    ['modul', '/module/akquisexyz', []],
  ])('markiert für %s auf %s: %j', (seite, pfad, erwartet) => {
    expect(markiert(navigationFuerZugang(seite, zugang('betreuer'), pfad))).toEqual(erwartet);
  });

  it('markiert nie zwei Einträge, auch wenn dieselbe Adresse in zwei Gruppen steht', () => {
    const doppelt: NavGruppe = { kennung: 'zwei', name: 'Zwei', offen: true, eintraege: [eintrag('kern', 'Agenten (Kopie)', '/agenten')] };
    const nav = navigationFuerZugang('betrieb', zugang('betreuer', { navigation: { gruppen: [BETRIEB, doppelt] } }), '/agenten');

    expect(markiert(nav)).toEqual(['Agenten']);
  });

  it('nimmt ohne Pfad den üblichen Pfad der Seite; der Pfad der Seite behält die Abfrage nicht', () => {
    expect(navigationFuerZugang('konto', zugang('betreuer')).pfad).toBe('/konto');
    expect(navigationFuerZugang('betrieb', zugang('betreuer'), '/agenten/x?bereich=mails').pfad).toBe('/agenten/x');
  });
});

describe('Zahl am Eintrag', () => {
  const posteingang = (postfaecher: Record<string, number>) => ({ gesamt: 0, zahlen: { freigabe: 0, chat: 0, postfach: 0, meldung: 0 }, eintraege: [], postfaecher });

  it('zeigt bei einem Modul mit Badge die Zeilen seines Postfachs, bei einem ohne Badge nichts', () => {
    const nav = navigationFuerZugang('dashboard', zugang('betreuer', { posteingang: posteingang({ akquise: 3 }) }));

    expect(nav.gruppen[1]?.eintraege.map((e) => e.zahl)).toEqual([3, undefined]);
  });

  it.each([[0], [undefined]])('zeigt bei %s Zeilen keine Zahl', (zeilen) => {
    const nav = navigationFuerZugang('dashboard', zugang('betreuer', { posteingang: posteingang(zeilen === undefined ? {} : { akquise: zeilen }) }));

    expect(nav.gruppen[1]?.eintraege[0]?.zahl).toBeUndefined();
  });

  it('zeigt bei „Freigaben" die offenen Entwürfe, nicht bei Störung oder null', () => {
    const offen = (zahl: number | undefined) => navigationFuerZugang('dashboard', zugang('betreuer', { freigaben: { offen: zahl } })).gruppen[0]?.eintraege.map((e) => e.zahl);

    expect(offen(4)).toEqual([undefined, undefined, 4]);
    expect(offen(0)).toEqual([undefined, undefined, undefined]);
    expect(offen(undefined)).toEqual([undefined, undefined, undefined]);
  });

  it('nennt die Art der Zahl für Screenreader am Eintrag: „offen" bei Freigaben, sonst „ungelesen", ohne Zahl nichts', () => {
    const nav = navigationFuerZugang('dashboard', zugang('betreuer', { freigaben: { offen: 4 }, posteingang: posteingang({ akquise: 3 }) }));

    expect(nav.gruppen[0]?.eintraege.map((e) => e.zahlWort)).toEqual([undefined, undefined, 'offen']);
    expect(nav.gruppen[1]?.eintraege.map((e) => e.zahlWort)).toEqual(['ungelesen', undefined]);
  });
});

describe('Rest', () => {
  it('bietet mit Sitzung ein Abmelden an und reicht die Glocke durch', () => {
    const glocke = { gesamt: 2, zahlen: { freigabe: 0, chat: 2, postfach: 0, meldung: 0 }, eintraege: [], postfaecher: {} };
    const nav = navigationFuerZugang('dashboard', zugang('betreuer', { posteingang: glocke }));

    expect(nav.abmelden).toBe(true);
    expect(nav.glocke).toBe(glocke);
  });

  it('zeigt den Update-Hinweis nur mit dem Recht „technik_sehen"', () => {
    const mitHinweis = (rolle: Rolle) => navigationFuerZugang('dashboard', zugang(rolle, { updateVerfuegbar: { text: 'verfügbar: 0.7.0' } })).updateHinweis;

    expect(mitHinweis('betreuer')).toEqual({ text: 'verfügbar: 0.7.0' });
    expect(mitHinweis('betriebs_admin')).toBeUndefined();
    expect(navigationFuerZugang('dashboard', undefined).updateHinweis).toBeUndefined();
  });

  it('zeigt an „Verwaltung" einen Punkt, wenn ein Update installierbar ist (COPI-140)', () => {
    const verwaltung = (rolle: Rolle, zusatz: Partial<Zugang>) => navigationFuerZugang('dashboard', zugang(rolle, zusatz)).verwaltung;

    expect(verwaltung('betreuer', { updateInstallierbar: true })?.punkt).toBe(true);
    expect(verwaltung('betreuer', {})?.punkt).toBe(false);
    // COPI-261: auch wer Module installieren darf; wer weder das noch die Technik sieht, nie.
    expect(verwaltung('betriebs_admin', { updateInstallierbar: true })?.punkt).toBe(true);
    expect(verwaltung('betriebs_admin', { updateInstallierbar: true, rechte: new Set(['benutzer_sehen']) })?.punkt).toBe(false);
  });
});
