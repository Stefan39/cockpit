/**
 * Modul-Ereignisse in der Glocke und auf der Übersicht „Benachrichtigungen" (COPI-260, E6) gegen eine echte PostgreSQL: mit
 * `betrifft` nur bei diesem Konto, ohne bei jedem Konto, das das Modul sieht und das Recht der Ereignisart hat; Schwere `info`
 * nie in der Glocke (aber über eine Regel im Kanal, ohne den Titel); älter als 7 Tage nicht mehr; der Titel überall maskiert.
 * Dazu die persönlichen Wege: nur Konten mit dem Recht bekommen die Zustellung.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { eigeneRolleAnlegen, kontoRolleVergeben } from '../src/auth/eigene-rollen-speicher.js';
import type { SitzungLesen } from '../src/auth/zwei-faktor-tor.js';
import { ereignisAusloesen, type EreignisDaten } from '../src/ereignisse/ausloesen.js';
import { kanalAnlegen, regelnSetzen, wegSetzen } from '../src/ereignisse/kanal-speicher.js';
import type { Senden } from '../src/ereignisse/kanaele.js';
import { kontoZugangLesen } from '../src/ereignisse/konto-zugang.js';
import { zustellungLaufen } from '../src/ereignisse/zustellung.js';
import { tresorAusUmgebung } from '../src/geheimnisse/tresor.js';
import { ereignisArten, registryLesen } from '../src/module/manifest/registry.js';
import { benachrichtigungenLesen, benachrichtigungFilterAus } from '../src/posteingang/benachrichtigungen.js';
import { posteingangTeileLesen, zugangLesenMitPosteingang } from '../src/posteingang/lesen.js';
import { QUELLE_MELDUNGEN } from '../src/posteingang/posteingang.js';
import { standSetzen } from '../src/posteingang/posteingang-speicher.js';
import { buildApp } from '../src/server/app.js';
import { betreuerDarf, betreuerZugriffeAbraeumen, ereignisseAbraeumen, kanaeleAbraeumen, kontenLoeschen, wissenModulEinspielen } from './hilfen.js';
import { viewZugangErstellen } from '../src/module/view-zugang.js';
import { testDatenbankUrl } from './testdatenbank.js';

const VIEW = 'v_modul_test_glocke_ereignis';
const MIT_FAKTOR: SitzungLesen = () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true });
const WEBHOOK = 'https://hooks.slack.com/services/T000/B000/SEHRGEHEIMESTOKEN';
const HTML_TITEL = '<script>alert(1)</script> & Co';

interface Person {
  readonly id: string;
  readonly rolle: Rolle;
}

const CARLA: Person = { id: 'konto-carla', rolle: 'betriebs_admin' };
const MIA: Person = { id: 'konto-mia', rolle: 'betrieb_mitarbeiter' };
const OLE: Person = { id: 'konto-ole', rolle: 'betrieb_mitarbeiter' };
/** Betreuer: sieht das Fachmodul erst nach Freigabe durch den Betriebs-Admin (COPI-134). */
const BEN: Person = { id: 'konto-ben', rolle: 'betreuer' };

describe.skipIf(!testDatenbankUrl)('Modul-Ereignisse in der Glocke (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let wer: Person;
  const tresor = tresorAusUmgebung(randomBytes(32).toString('base64'));

  async function ausloesen(kennung: string, daten: EreignisDaten = {}, betrifft?: string): Promise<number | undefined> {
    const katalog = ereignisArten(await registryLesen(pool));
    return ereignisAusloesen(pool, { schluessel: `wissen.${kennung}`, daten, ...(betrifft === undefined ? {} : { betrifft }) }, katalog, { mail: false });
  }

  async function zugangVon(person: Person): Promise<Zugang> {
    return kontoZugangLesen(pool, person.id, false, new Date());
  }

  /** Die Titel der Modul-Ereignisse unter den Meldungen der Glocke. */
  async function glocke(person: Person): Promise<string[]> {
    const teile = await posteingangTeileLesen(pool, viewZugangErstellen({ kern: pool }), await zugangVon(person), new Date());
    return (teile?.meldung?.eintraege ?? []).filter((eintrag) => eintrag.href.startsWith('/module/')).map((eintrag) => eintrag.titel);
  }

  /** Die Titel der Modul-Ereignisse auf der Übersicht. */
  async function uebersicht(person: Person): Promise<string[]> {
    const jetzt = new Date();
    const liste = await benachrichtigungenLesen(pool, viewZugangErstellen({ kern: pool }), await zugangVon(person), benachrichtigungFilterAus({}, jetzt), jetzt);
    return liste.filter((eintrag) => eintrag.art === 'meldung' && eintrag.modul === 'wissen').map((eintrag) => eintrag.titel);
  }

  async function sichtbarBei(person: Person): Promise<{ glocke: string[]; uebersicht: string[] }> {
    return { glocke: await glocke(person), uebersicht: await uebersicht(person) };
  }

  async function rechtGeben(person: Person): Promise<void> {
    const rolle = await eigeneRolleAnlegen(pool, { name: 'Ideen', rechte: ['wissen.ideen_entscheiden'], module: [], von: CARLA.id });
    await kontoRolleVergeben(pool, person.id, rolle, CARLA.id);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(`
      DROP VIEW IF EXISTS cockpit.${VIEW};
      DROP TABLE IF EXISTS cockpit.glocke_ereignis_quelle;
      CREATE TABLE cockpit.glocke_ereignis_quelle (id text PRIMARY KEY, titel text NOT NULL, status text NOT NULL, aktualisiert_am timestamptz NOT NULL DEFAULT now());
      CREATE VIEW cockpit.${VIEW} AS SELECT id, titel, status, aktualisiert_am FROM cockpit.glocke_ereignis_quelle;
    `);
    const basis = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle: wer.rolle, zweiterFaktorAktiv: true, benutzerId: wer.id });
    // Ein gereichter Zugangsleser bekommt den Posteingang nicht von selbst (app.ts): hier wie im Betrieb dazu.
    app = buildApp({ nodeEnv: 'test' }, { pool, jetzt: () => new Date(), sitzungLesen: MIT_FAKTOR, zugangLesen: zugangLesenMitPosteingang(basis, pool, () => new Date()) });
    await app.ready();
  });

  beforeEach(async () => {
    wer = CARLA;
    await kontenLoeschen(pool);
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    for (const person of [CARLA, MIA, OLE]) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle, "twoFactorEnabled") VALUES ($1, $1, $2, true, $3, true)`, [person.id, `${person.id}@example.org`, person.rolle]);
      // Ein Lesestand vor allen Ereignissen des Tests: sonst legt das erste Lesen ihn auf jetzt, und alles davor gilt als gelesen.
      await standSetzen(pool, person.id, QUELLE_MELDUNGEN, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
    }
    await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle, betreuer_art, "twoFactorEnabled") VALUES ($1, $1, $2, true, 'betreuer', 'haupt', true)`, [BEN.id, `${BEN.id}@example.org`]);
    await standSetzen(pool, BEN.id, QUELLE_MELDUNGEN, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
    await wissenModulEinspielen(pool, VIEW);
  });

  afterAll(async () => {
    await app.close();
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query(`DROP VIEW IF EXISTS cockpit.${VIEW}; DROP TABLE IF EXISTS cockpit.glocke_ereignis_quelle;`);
    await pool.end();
  });

  it('ein Ereignis mit betrifft erscheint nur bei diesem Konto, in Glocke und Übersicht', async () => {
    await ausloesen('idee-neu', { titel: 'Dark Mode' }, MIA.id);

    expect(await sichtbarBei(MIA)).toEqual({ glocke: ['Neue Idee: Dark Mode'], uebersicht: ['Neue Idee: Dark Mode'] });
    expect(await sichtbarBei(CARLA)).toEqual({ glocke: [], uebersicht: [] });
    expect(await sichtbarBei(OLE)).toEqual({ glocke: [], uebersicht: [] });
  });

  it('ein Ereignis mit betrifft an ein Konto, das das Modul nicht sieht, erscheint nirgends; nach der Freigabe schon', async () => {
    await ausloesen('idee-neu', { titel: 'Dark Mode' }, BEN.id);

    expect(await sichtbarBei(BEN)).toEqual({ glocke: [], uebersicht: [] });
    expect(await sichtbarBei(CARLA)).toEqual({ glocke: [], uebersicht: [] });
    await betreuerDarf(pool, 'wissen', 'lesen');
    expect(await sichtbarBei(BEN)).toEqual({ glocke: ['Neue Idee: Dark Mode'], uebersicht: ['Neue Idee: Dark Mode'] });
  });

  it('ein Ereignis mit betrifft erscheint beim Konto auch ohne das Recht der Ereignisart', async () => {
    await ausloesen('konflikt', { titel: 'ideen/dark-mode.md' }, MIA.id);

    expect(await sichtbarBei(MIA)).toEqual({ glocke: ['Konflikt im Abgleich: ideen/dark-mode.md'], uebersicht: ['Konflikt im Abgleich: ideen/dark-mode.md'] });
    expect(await sichtbarBei(OLE)).toEqual({ glocke: [], uebersicht: [] });
  });

  it('ein Ereignis ohne betrifft erscheint bei jedem Konto, das das Modul sieht', async () => {
    await ausloesen('idee-neu', { idee: 'i-1' });

    for (const person of [CARLA, MIA, OLE]) {
      expect(await sichtbarBei(person)).toEqual({ glocke: ['Neue Idee'], uebersicht: ['Neue Idee'] });
    }
  });

  it('verlangt die Ereignisart ein Recht, sehen es ohne betrifft nur Konten mit dem Recht (F4: der Betriebs-Admin hat es)', async () => {
    await ausloesen('konflikt', { titel: 'ideen/dark-mode.md' });

    expect((await sichtbarBei(CARLA)).glocke).toEqual(['Konflikt im Abgleich: ideen/dark-mode.md']);
    expect(await sichtbarBei(MIA)).toEqual({ glocke: [], uebersicht: [] });
    await rechtGeben(MIA);
    expect((await sichtbarBei(MIA)).glocke).toEqual(['Konflikt im Abgleich: ideen/dark-mode.md']);
  });

  it('ein Ereignis eines deaktivierten Moduls erscheint nicht mehr', async () => {
    await ausloesen('idee-neu', { titel: 'Dark Mode' });
    await pool.query('UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL');

    expect(await sichtbarBei(CARLA)).toEqual({ glocke: [], uebersicht: [] });
  });

  it('die Schwere info erscheint nie in der Glocke, die Regel legt aber die Zustellung an den Kanal an, ohne den Titel', async () => {
    const kanal = await kanalAnlegen(pool, tresor, { art: 'slack', name: 'Team', geheimnis: WEBHOOK, von: CARLA.id });
    await regelnSetzen(pool, CARLA.id, new Set([`wissen.notiz|${String(kanal)}`]), ereignisArten(await registryLesen(pool)));
    await ausloesen('notiz', { titel: 'Vertrauliche Notiz' });

    expect(await sichtbarBei(CARLA)).toEqual({ glocke: [], uebersicht: [] });
    expect((await pool.query('SELECT weg, ziel FROM cockpit.ereignis_zustellung')).rows).toEqual([{ weg: 'kanal', ziel: String(kanal) }]);

    const gesendet: string[] = [];
    const senden: Senden = (_url, init) => {
      gesendet.push(String(init.body));
      return Promise.resolve(new Response('ok', { status: 200 }));
    };
    const log = { error: () => undefined, warn: () => undefined };
    await zustellungLaufen({ pool, senden, zeitlimitMs: 1000, basisUrl: 'http://localhost:3000', log, ...(tresor ? { tresor } : {}) }, new Date());
    expect(gesendet).toHaveLength(1);
    expect(gesendet[0]).toContain('Notiz');
    expect(gesendet[0]).not.toContain('Vertrauliche');
    await kanaeleAbraeumen(pool);
  });

  it('ein Ereignis älter als 7 Tage erscheint nicht mehr', async () => {
    await pool.query(`INSERT INTO cockpit.ereignis (schluessel, schwere, daten, ausgeloest_am) VALUES ('wissen.idee-neu', 'achtung', '{"titel":"Alt"}', now() - interval '8 days')`);
    await pool.query(`INSERT INTO cockpit.ereignis (schluessel, schwere, daten, ausgeloest_am) VALUES ('wissen.idee-neu', 'achtung', '{"titel":"Frisch"}', now() - interval '6 days')`);

    expect(await sichtbarBei(CARLA)).toEqual({ glocke: ['Neue Idee: Frisch'], uebersicht: ['Neue Idee: Frisch'] });
  });

  it('persönliche Wege: nur Konten mit dem Recht der Ereignisart bekommen die Zustellung', async () => {
    for (const person of [CARLA, MIA]) {
      await wegSetzen(pool, person.id, 'wissen.konflikt', 'push', true);
    }
    await ausloesen('konflikt');
    expect((await pool.query('SELECT weg, ziel FROM cockpit.ereignis_zustellung ORDER BY ziel')).rows).toEqual([{ weg: 'push', ziel: CARLA.id }]);

    await ereignisseAbraeumen(pool);
    await rechtGeben(MIA);
    await ausloesen('konflikt');
    expect((await pool.query('SELECT weg, ziel FROM cockpit.ereignis_zustellung ORDER BY ziel')).rows).toEqual([
      { weg: 'push', ziel: CARLA.id },
      { weg: 'push', ziel: MIA.id },
    ]);
  });

  it('persönliche Wege: ein Modul-Ereignis mit betrifft geht nur an dieses Konto, auch wenn andere den Weg eingeschaltet haben', async () => {
    for (const person of [CARLA, MIA, OLE]) {
      await wegSetzen(pool, person.id, 'wissen.idee-neu', 'push', true);
    }
    await ausloesen('idee-neu', { titel: 'Zurück an dich' }, MIA.id);

    expect((await pool.query('SELECT weg, ziel FROM cockpit.ereignis_zustellung ORDER BY ziel')).rows).toEqual([{ weg: 'push', ziel: MIA.id }]);
  });

  it('persönliche Wege: ein Modul-Ereignis mit betrifft einer Art mit Recht erreicht das Konto auch ohne das Recht, wie die Glocke', async () => {
    for (const person of [MIA, OLE]) {
      await wegSetzen(pool, person.id, 'wissen.konflikt', 'push', true);
    }
    await ausloesen('konflikt', { titel: 'ideen/dark-mode.md' }, MIA.id);

    expect((await sichtbarBei(MIA)).glocke).toEqual(['Konflikt im Abgleich: ideen/dark-mode.md']);
    expect((await pool.query('SELECT weg, ziel FROM cockpit.ereignis_zustellung ORDER BY ziel')).rows).toEqual([{ weg: 'push', ziel: MIA.id }]);
  });

  it('persönliche Wege: ein Modul-Ereignis mit betrifft an ein Konto, das das Modul nicht sieht, wird nicht zugestellt', async () => {
    await wegSetzen(pool, BEN.id, 'wissen.konflikt', 'push', true);
    await ausloesen('konflikt', {}, BEN.id);

    expect((await pool.query('SELECT weg, ziel FROM cockpit.ereignis_zustellung')).rows).toEqual([]);
  });

  it('persönliche Wege: ein Kern-Ereignis mit betrifft geht weiter an alle, die den Weg eingeschaltet haben und es sehen', async () => {
    // `kern.freigabe-offen` verlangt `technik_sehen`: das hat der Betreuer.
    await wegSetzen(pool, BEN.id, 'kern.freigabe-offen', 'push', true);
    const katalog = ereignisArten(await registryLesen(pool));
    await ereignisAusloesen(pool, { schluessel: 'kern.freigabe-offen', betrifft: MIA.id, daten: { anzahl: 1 } }, katalog, { mail: false });

    expect((await pool.query('SELECT weg, ziel FROM cockpit.ereignis_zustellung')).rows).toEqual([{ weg: 'push', ziel: BEN.id }]);
  });

  it('ein Modul-Update steht in Glocke und Übersicht bei Konten mit dem Recht, Module zu installieren', async () => {
    const katalog = ereignisArten(await registryLesen(pool));
    await ereignisAusloesen(pool, { schluessel: 'kern.modul-update', daten: { modul: 'wissen' } }, katalog, { mail: false });
    await ereignisAusloesen(pool, { schluessel: 'kern.freigabe-offen', daten: { anzahl: 1 } }, katalog, { mail: false });
    const kernEintraege = async (person: Person): Promise<{ glocke: unknown[]; uebersicht: unknown[] }> => {
      const jetzt = new Date();
      const views = viewZugangErstellen({ kern: pool });
      const teile = await posteingangTeileLesen(pool, views, await zugangVon(person), jetzt);
      const liste = await benachrichtigungenLesen(pool, views, await zugangVon(person), benachrichtigungFilterAus({ quelle: 'kern' }, jetzt), jetzt);
      return {
        glocke: (teile?.meldung?.eintraege ?? []).map(({ herkunft, titel, href }) => ({ herkunft, titel, href })),
        // Ohne die Meldungen der Wachen: die können andere Dateien desselben Workers zurücklassen (Demo-Seed).
        uebersicht: liste.filter((eintrag) => eintrag.href !== '/meldungen').map(({ quelle, modul, titel, href }) => ({ quelle, modul, titel, href })),
      };
    };

    const href = '/verwaltung/system/updates/module';
    expect(await kernEintraege(CARLA)).toEqual({
      glocke: [{ herkunft: 'Betrieb', titel: 'Modul-Update verfügbar', href }],
      uebersicht: [{ quelle: 'kern', modul: undefined, titel: 'Modul-Update verfügbar', href }],
    });
    expect(await kernEintraege(MIA)).toEqual({ glocke: [], uebersicht: [] });
  });

  it('ein gescheitertes Update steht in der Glocke bei Konten mit dem Recht, die Technik zu sehen', async () => {
    const katalog = ereignisArten(await registryLesen(pool));
    await ereignisAusloesen(pool, { schluessel: 'kern.update-fehlgeschlagen', daten: { eingriff: 7, art: 'cockpit-image' } }, katalog, { mail: false });
    const glocke = async (person: Person): Promise<unknown[]> => {
      const teile = await posteingangTeileLesen(pool, viewZugangErstellen({ kern: pool }), await zugangVon(person), new Date());
      return (teile?.meldung?.eintraege ?? []).map(({ titel, href }) => ({ titel, href }));
    };

    expect(await glocke(BEN)).toEqual([{ titel: 'Update fehlgeschlagen', href: '/verwaltung/system/updates' }]);
    expect(await glocke(MIA)).toEqual([]);
  });

  it('ein gescheitertes Modul-Update führt auf den Reiter Module, wo der Antrag mit seinem Grund steht', async () => {
    const katalog = ereignisArten(await registryLesen(pool));
    await ereignisAusloesen(pool, { schluessel: 'kern.update-fehlgeschlagen', daten: { eingriff: 8, art: 'modul' } }, katalog, { mail: false });

    const teile = await posteingangTeileLesen(pool, viewZugangErstellen({ kern: pool }), await zugangVon(BEN), new Date());

    expect((teile?.meldung?.eintraege ?? []).map(({ titel, href }) => ({ titel, href }))).toEqual([{ titel: 'Update fehlgeschlagen', href: '/verwaltung/system/updates/module' }]);
  });

  it('maskiert den Titel auf der Übersicht und im Posteingang der Seite', async () => {
    await ausloesen('idee-neu', { titel: HTML_TITEL });

    const maskiert = 'Neue Idee: &lt;script&gt;alert(1)&lt;/script&gt; &amp; Co';
    const uebersichtSeite = (await app.inject({ method: 'GET', url: '/benachrichtigungen' })).body;
    // Das Panel, das die Glocke beim Öffnen lädt.
    const glockenPanel = (await app.inject({ method: 'GET', url: '/posteingang?gelesene=1' })).body;

    for (const html of [uebersichtSeite, glockenPanel]) {
      expect(html).toContain(maskiert);
      expect(html).not.toContain('<script>alert(1)');
    }
  });
});
