/**
 * Der Zustelltakt (COPI-259, E8/E9, Review Focus 5) gegen die echte Datenbank: Kanäle und Regeln der Instanz, persönliche Wege,
 * Wiederholung mit Abstand, Beanspruchung (zwei Läufer stellen nie dieselbe Zeile zu) und der Schutz der Geheimnisse.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { vapidErzeugen, type PushKonfiguration, type Versender } from '../src/chat/push.js';
import { aboSpeichern } from '../src/chat/push-speicher.js';
import { ereignisAusloesen, type NeuesEreignis } from '../src/ereignisse/ausloesen.js';
import { kanalAnlegen, kanalEntfernen, regelnSetzen, wegSetzen } from '../src/ereignisse/kanal-speicher.js';
import type { Senden } from '../src/ereignisse/kanaele.js';
import { KERN_KATALOG } from '../src/ereignisse/kern-ereignisse.js';
import { kernEreignisMelden, zustellungenAbwarten } from '../src/ereignisse/melden.js';
import { zustellStandSetzen, zustellungenBeanspruchen } from '../src/ereignisse/speicher.js';
import { ZUSTELL_ABSTAENDE_MINUTEN, ZUSTELL_VERSUCHE, zustellungLaufen, type ZustellAbhaengigkeiten } from '../src/ereignisse/zustellung.js';
import { tresorAusUmgebung } from '../src/geheimnisse/tresor.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';
import { ereignisArten, registryLesen } from '../src/module/manifest/registry.js';
import { buildApp } from '../src/server/app.js';
import { ereignisseAbraeumen, kanaeleAbraeumen, kontenLoeschen, kontoEinrichten, navModulEinfuegen, wieImBetrieb, type Konto } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const T0 = new Date('2026-12-16T09:00:00Z');
const MINUTE = 60_000;
const nach = (minuten: number, von: Date = T0): Date => new Date(von.getTime() + minuten * MINUTE);
const WEBHOOK = 'https://hooks.slack.com/services/T000/B000/SEHRGEHEIMESTOKEN';
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const UPDATE = 'kern.update-verfuegbar';
const PAAR = vapidErzeugen();
const PUSH: PushKonfiguration = { oeffentlich: PAAR.oeffentlich, privat: PAAR.privat, kontakt: 'mailto:cockpit@localhost' };
const ABO = { endpoint: 'https://fcm.googleapis.com/fcm/send/geraet-anna', p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' };

describe.skipIf(!testDatenbankUrl)('Zustelltakt (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let anna: Konto;
  let bert: Konto;
  let admin: Konto;
  const tresor = tresorAusUmgebung(randomBytes(32).toString('base64'));
  const gesendet: Nachricht[] = [];
  const aufrufe: { url: string; rumpf: string }[] = [];
  const pushes: { endpoint: string; rumpf: string }[] = [];
  const logZeilen: string[] = [];
  let antwort: (url: string) => Response | Promise<Response> = () => new Response('ok', { status: 200 });
  let mailAusfall = false;

  const versand: Mailversand = {
    senden: (nachricht) => {
      if (mailAusfall) {
        return Promise.reject(new Error(`SMTP verweigert ${nachricht.an}`));
      }
      gesendet.push(nachricht);
      return Promise.resolve();
    },
  };
  const senden: Senden = async (url, init) => {
    aufrufe.push({ url, rumpf: String(init.body) });
    return antwort(url);
  };
  const versender: Versender = (abo, rumpf) => {
    pushes.push({ endpoint: abo.endpoint, rumpf });
    return Promise.resolve({});
  };
  const log = { error: (objekt: object, meldung: string) => logZeilen.push(`${meldung} ${JSON.stringify(objekt)}`), warn: (objekt: object, meldung: string) => logZeilen.push(`${meldung} ${JSON.stringify(objekt)}`) };

  const abh = (extra: Partial<ZustellAbhaengigkeiten> = {}): ZustellAbhaengigkeiten => ({
    pool,
    versand,
    senden,
    zeitlimitMs: 1000,
    basisUrl: BASIS_URL,
    betreiberInstanz: false,
    push: { konfiguration: PUSH, versender },
    log,
    ...(tresor ? { tresor } : {}),
    ...extra,
  });

  const zeilen = async <T extends pg.QueryResultRow>(sql: string, werte: unknown[] = []): Promise<T[]> => (await pool.query<T>(sql, werte)).rows;
  const zustellungen = () => zeilen<{ weg: string; ziel: string; zustand: string; versuche: number; letzter_fehler: string | null; naechster_versuch_am: Date | null }>('SELECT weg, ziel, zustand, versuche, letzter_fehler, naechster_versuch_am FROM cockpit.ereignis_zustellung ORDER BY id');
  const ausloesen = (schluessel: NeuesEreignis['schluessel'] = UPDATE, daten: Record<string, string | number | boolean> = { ziel: 'abcdef012345' }, betrifft?: string) =>
    ereignisAusloesen(pool, { schluessel, daten, ...(betrifft ? { betrifft } : {}) }, KERN_KATALOG);
  async function slackKanal(name = 'Team'): Promise<number> {
    return kanalAnlegen(pool, tresor, { art: 'slack', name, geheimnis: WEBHOOK, von: admin.id });
  }
  const regel = (kanaele: number[], schluessel = UPDATE) => regelnSetzen(pool, admin.id, new Set(kanaele.map((id) => `${schluessel}|${id}`)), KERN_KATALOG);

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, versand });
    anna = await kontoEinrichten(app, auth, { email: 'anna@example.org', passwort: PASSWORT, name: 'Anna', mitZweitemFaktor: true });
    bert = await kontoEinrichten(app, auth, { email: 'bert@example.org', passwort: PASSWORT, name: 'Bert', mitZweitemFaktor: true });
    admin = await kontoEinrichten(app, auth, { email: 'admin@example.org', passwort: PASSWORT, name: 'Admin', mitZweitemFaktor: true });
    await pool.query(`UPDATE cockpit."user" SET rolle = 'betreuer' WHERE id = $1`, [anna.id]);
    await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = $1`, [bert.id]);
    await pool.query(`UPDATE cockpit."user" SET rolle = 'betriebs_admin', aktiviert_am = COALESCE(aktiviert_am, now()) WHERE id = $1`, [admin.id]);
  }, 90_000);

  beforeEach(async () => {
    gesendet.length = 0;
    aufrufe.length = 0;
    pushes.length = 0;
    logZeilen.length = 0;
    antwort = () => new Response('ok', { status: 200 });
    mailAusfall = false;
    await ereignisseAbraeumen(pool);
    await kanaeleAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.push_abo');
  });

  afterAll(async () => {
    await app.close();
    await pool.query('DELETE FROM cockpit.push_abo');
    await kontenLoeschen(pool);
    await pool.end();
  });

  describe('Kanäle der Instanz', () => {
    it('legt für eine Regel der Instanz eine Zustellung an den Kanal an, nicht für ein anderes Ereignis', async () => {
      const kanal = await slackKanal();
      await regel([kanal]);
      const id = await ausloesen();
      await ausloesen('kern.freigabe-offen', { anzahl: 2 });
      expect(await zustellungen()).toEqual([{ weg: 'kanal', ziel: String(kanal), zustand: 'offen', versuche: 0, letzter_fehler: null, naechster_versuch_am: null }]);
      expect(id).toBeDefined();
    });

    it('nimmt für den Kanal den Titel zur aktion, nicht den Namen der Ereignisart (N5)', async () => {
      const kanal = await slackKanal();
      await regelnSetzen(pool, admin.id, new Set([`kern.betreuer-neu|${kanal}`, `kern.admin-vertretung|${kanal}`]), KERN_KATALOG);
      await ausloesen('kern.betreuer-neu', { aktion: 'gesperrt' }, anna.id);
      await ausloesen('kern.admin-vertretung', { aktion: 'admin-eingeladen' }, admin.id);
      await zustellungLaufen(abh(), T0);
      const rumpf = aufrufe.map((aufruf) => aufruf.rumpf).join('\n');
      expect(rumpf).toContain('Betreuer-Person gesperrt');
      expect(rumpf).toContain('Betriebs-Admin eingeladen');
      expect(rumpf).not.toContain('Neuer Betreuer');
    });

    it('stellt zu: Slack-Rumpf mit Name des Ereignisses und Link, ohne Fachdaten, und vermerkt „zugestellt“', async () => {
      await regel([await slackKanal()]);
      await ausloesen();
      const ergebnis = await zustellungLaufen(abh(), T0);
      expect(ergebnis).toEqual({ zugestellt: 1, fehlgeschlagen: 0 });
      expect(aufrufe).toHaveLength(1);
      expect(aufrufe[0]?.url).toBe(WEBHOOK);
      expect(aufrufe[0]?.rumpf).toContain('Update verfügbar');
      expect(aufrufe[0]?.rumpf).toContain(`${BASIS_URL}/benachrichtigungen`);
      expect(aufrufe[0]?.rumpf).not.toContain('abcdef012345');
      expect((await zustellungen())[0]).toMatchObject({ zustand: 'zugestellt', versuche: 1, letzter_fehler: null });
    });

    it('drei Fehlversuche → fehlgeschlagen, die Abstände werden eingehalten', async () => {
      expect(ZUSTELL_VERSUCHE).toBe(3);
      expect(ZUSTELL_ABSTAENDE_MINUTEN).toEqual([1, 5, 30]);
      antwort = () => new Response(`Fehler ${WEBHOOK}`, { status: 500 });
      await regel([await slackKanal()]);
      await ausloesen();

      expect(await zustellungLaufen(abh(), T0)).toEqual({ zugestellt: 0, fehlgeschlagen: 0 });
      expect((await zustellungen())[0]).toMatchObject({ zustand: 'offen', versuche: 1, letzter_fehler: 'slack-500' });
      expect((await zustellungen())[0]?.naechster_versuch_am?.getTime()).toBe(nach(1).getTime());

      await zustellungLaufen(abh(), nach(0.5));
      expect(aufrufe).toHaveLength(1);

      await zustellungLaufen(abh(), nach(1));
      expect((await zustellungen())[0]).toMatchObject({ zustand: 'offen', versuche: 2 });
      expect((await zustellungen())[0]?.naechster_versuch_am?.getTime()).toBe(nach(6).getTime());
      await zustellungLaufen(abh(), nach(5));
      expect(aufrufe).toHaveLength(2);

      expect(await zustellungLaufen(abh(), nach(6))).toEqual({ zugestellt: 0, fehlgeschlagen: 1 });
      expect((await zustellungen())[0]).toMatchObject({ zustand: 'fehlgeschlagen', versuche: 3, letzter_fehler: 'slack-500' });
      expect(aufrufe).toHaveLength(3);

      await zustellungLaufen(abh(), nach(120));
      expect(aufrufe).toHaveLength(3);
    });

    it('ein Kanal kaputt, der andere stellt zu', async () => {
      antwort = (url) => (url === WEBHOOK ? new Response('nein', { status: 500 }) : new Response('ok'));
      const kaputt = await slackKanal('Kaputt');
      const mail = await kanalAnlegen(pool, tresor, { art: 'mail', name: 'Postfach', ziel: 'team@example.org', von: admin.id });
      await regel([kaputt, mail]);
      await ausloesen();
      expect(await zustellungLaufen(abh(), T0)).toEqual({ zugestellt: 1, fehlgeschlagen: 0 });
      expect(gesendet.map((m) => m.an)).toEqual(['team@example.org']);
      expect(gesendet[0]?.betreff).toBe('Update verfügbar');
      const stand = await zustellungen();
      expect(stand.map((z) => [z.ziel, z.zustand])).toEqual([[String(kaputt), 'offen'], [String(mail), 'zugestellt']]);
    });

    it('ein gelöschter Kanal stellt nicht mehr zu, weder eine offene Zeile noch eine neue', async () => {
      const kanal = await slackKanal();
      await regel([kanal]);
      await ausloesen();
      expect(await kanalEntfernen(pool, kanal, admin.id)).toBe(true);
      expect(await zustellungLaufen(abh(), T0)).toEqual({ zugestellt: 0, fehlgeschlagen: 1 });
      expect(aufrufe).toHaveLength(0);
      expect((await zustellungen())[0]).toMatchObject({ zustand: 'fehlgeschlagen', letzter_fehler: 'kanal-geloescht' });
      await ausloesen();
      expect(await zustellungen()).toHaveLength(1);
    });

    it('ohne Schlüssel schlägt ein vorhandener Slack-Kanal mit „kein-schluessel“ fehl, ein Mail-Kanal geht weiter', async () => {
      const slack = await slackKanal();
      const mail = await kanalAnlegen(pool, tresor, { art: 'mail', name: 'Postfach', ziel: 'team@example.org', von: admin.id });
      await regel([slack, mail]);
      await ausloesen();
      const ohne = abh();
      delete (ohne as { tresor?: unknown }).tresor;
      expect(await zustellungLaufen(ohne, T0)).toEqual({ zugestellt: 1, fehlgeschlagen: 1 });
      expect((await zustellungen()).map((z) => [z.zustand, z.letzter_fehler])).toEqual([['fehlgeschlagen', 'kein-schluessel'], ['zugestellt', null]]);
    });

    it('Review Focus 5: kein Geheimnis in Tabelle, Log oder Fehlercode, auch bei Telegram', async () => {
      antwort = () => new Response(`${TOKEN} ${WEBHOOK}`, { status: 401 });
      const telegram = await kanalAnlegen(pool, tresor, { art: 'telegram', name: 'Bot', ziel: '-1001234567890', geheimnis: TOKEN, von: admin.id });
      await regel([telegram, await slackKanal()]);
      await ausloesen();
      for (let minute = 0; minute <= 40; minute += 6) {
        await zustellungLaufen(abh(), nach(minute));
      }
      expect((await zustellungen()).map((z) => z.letzter_fehler)).toEqual(['telegram-401', 'slack-401']);
      const alles = JSON.stringify([await zustellungen(), logZeilen, await zeilen('SELECT * FROM cockpit.protokoll')]);
      for (const geheim of [TOKEN, 'SEHRGEHEIMESTOKEN', 'hooks.slack.com', 'api.telegram.org']) {
        expect(alles).not.toContain(geheim);
      }
      const gespeichert = (await zeilen<{ geheimnis: Buffer }>('SELECT geheimnis FROM cockpit.ereignis_kanal WHERE art = $1', ['telegram']))[0]?.geheimnis;
      expect(gespeichert?.toString('utf8')).not.toContain(TOKEN);
    });
  });

  describe('Ereignisse von Modulen (COPI-280)', () => {
    beforeEach(async () => {
      await pool.query('DELETE FROM cockpit.modul');
    });

    afterAll(async () => {
      await pool.query('DELETE FROM cockpit.modul');
    });

    it.each([
      ['Neuer Eintrag', 'lager: Neuer Eintrag'],
      ['Ausfall im lager', 'Ausfall im lager'],
      ['Lagerausfall im Kühlhaus', 'lager: Lagerausfall im Kühlhaus'],
    ])('nennt das Modul in Kanal, Mail und Push, aber nicht doppelt: „%s“', async (name, erwartet) => {
      await navModulEinfuegen(pool, 'lager', 'fach', 'betriebs_admin', 'fachlich', true, false, { ereignisse: [{ kennung: 'neu', name, schwere: 'info' }] });
      const katalog = ereignisArten(await registryLesen(pool));
      const post = await kanalAnlegen(pool, tresor, { art: 'mail', name: 'Postfach', ziel: 'team@example.org', von: admin.id });
      await regelnSetzen(pool, admin.id, new Set([`lager.neu|${await slackKanal()}`, `lager.neu|${post}`]), katalog);
      await aboSpeichern(pool, admin.id, ABO);
      await wegSetzen(pool, admin.id, 'lager.neu', 'mail', true);
      await wegSetzen(pool, admin.id, 'lager.neu', 'push', true);
      await ereignisAusloesen(pool, { schluessel: 'lager.neu', daten: {} }, katalog);

      expect(await zustellungLaufen(abh(), T0)).toEqual({ zugestellt: 4, fehlgeschlagen: 0 });

      expect((JSON.parse(aufrufe[0]?.rumpf ?? '{}') as { text: string }).text.split('\n')[0]).toContain(erwartet);
      expect(gesendet.map((m) => m.betreff)).toEqual([erwartet, erwartet]);
      expect(JSON.parse(pushes[0]?.rumpf ?? '{}')).toMatchObject({ titel: 'Cockpit', text: erwartet });
      expect(aufrufe[0]?.rumpf).not.toContain('lager: lager');
    });
  });

  describe('Beanspruchung', () => {
    it('beansprucht nie mehr als „hoechstens“, auch wenn PostgreSQL einen Nested Loop plant', async () => {
      await regel([await slackKanal()]);
      for (let n = 0; n < 12; n++) {
        await ausloesen(UPDATE, { ziel: `ziel-${n}` });
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Ohne diese Pläne bleibt nur der Nested Loop, der eine Unterabfrage je Zeile neu auswertet.
        for (const plan of ['hashjoin', 'mergejoin', 'material', 'hashagg', 'sort']) {
          await client.query(`SET LOCAL enable_${plan} = off`);
        }

        const beansprucht = await zustellungenBeanspruchen(client, { jetzt: T0, versucheHoechstens: ZUSTELL_VERSUCHE, fristSekunden: 120, hoechstens: 1 });

        expect(beansprucht).toHaveLength(1);
        const versuche = await client.query<{ versuche: number }>('SELECT versuche FROM cockpit.ereignis_zustellung ORDER BY id');
        expect(versuche.rows.map((zeile) => zeile.versuche)).toEqual([1, ...Array<number>(11).fill(0)]);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    it('zwei gleichzeitige Läufer stellen keine Zeile doppelt zu', async () => {
      const kanaele = await Promise.all([slackKanal('Eins'), slackKanal('Zwei'), slackKanal('Drei')]);
      await regel(kanaele);
      for (let i = 0; i < 4; i++) {
        await ausloesen(UPDATE, { ziel: `abcdef01234${String(i)}` });
      }
      antwort = async () => {
        await new Promise((fertig) => setTimeout(fertig, 20));
        return new Response('ok');
      };
      const [a, b] = await Promise.all([zustellungLaufen(abh(), T0), zustellungLaufen(abh(), T0)]);
      expect(a.zugestellt + b.zugestellt).toBe(12);
      expect(aufrufe).toHaveLength(12);
      expect((await zustellungen()).every((z) => z.zustand === 'zugestellt' && z.versuche === 1)).toBe(true);
    });

    it('die Frist gilt je Zeile: ein langsamer Läufer behält nicht den ganzen Stapel, ein zweiter nimmt nur Freie', async () => {
      const kanaele = await Promise.all([slackKanal('Eins'), slackKanal('Zwei'), slackKanal('Drei')]);
      await regel(kanaele);
      await ausloesen();
      let laeuft = 0;
      let hoechstens = 0;
      antwort = async () => {
        laeuft++;
        hoechstens = Math.max(hoechstens, laeuft);
        await new Promise((fertig) => setTimeout(fertig, 60));
        laeuft--;
        return new Response('ok');
      };
      const langsam = zustellungLaufen(abh(), T0);
      await vi.waitFor(() => expect(aufrufe.length).toBeGreaterThan(0));
      const zweiter = await zustellungLaufen(abh(), nach(1));
      await langsam;
      expect(aufrufe).toHaveLength(3);
      expect(zweiter.zugestellt + (await zustellungen()).filter((z) => z.zustand === 'zugestellt').length).toBeGreaterThanOrEqual(3);
      expect((await zustellungen()).every((z) => z.versuche === 1)).toBe(true);
      expect(hoechstens).toBeLessThanOrEqual(2);
    });

    it('der sofortige Versuch und der Takt senden nie doppelt', async () => {
      let freigeben: (() => void) | undefined;
      const haengend: Mailversand = { senden: (n) => new Promise<void>((fertig) => { freigeben = () => { gesendet.push(n); fertig(); }; }) };
      const id = await kernEreignisMelden({ pool, versand: haengend, jetzt: T0, log, betreiberInstanz: false }, { schluessel: 'kern.anmeldung-neu', betrifft: anna.id });
      expect(id).toBeDefined();
      await vi.waitFor(() => expect(freigeben).toBeDefined());
      expect(await zustellungLaufen(abh({ versand: haengend }), T0)).toEqual({ zugestellt: 0, fehlgeschlagen: 0 });
      expect(await zustellungLaufen(abh({ versand: haengend }), nach(1))).toEqual({ zugestellt: 0, fehlgeschlagen: 0 });
      freigeben?.();
      await zustellungenAbwarten();
      expect(await zustellungLaufen(abh(), nach(10))).toEqual({ zugestellt: 0, fehlgeschlagen: 0 });
      expect(gesendet).toHaveLength(1);
      expect((await zustellungen())[0]).toMatchObject({ zustand: 'zugestellt', versuche: 1 });
    });

    it('ein Takt, der zuerst kommt, stellt zu, und der sofortige Versuch findet nichts mehr', async () => {
      const id = await ereignisAusloesen(pool, { schluessel: 'kern.anmeldung-neu', betrifft: anna.id }, KERN_KATALOG);
      expect(id).toBeDefined();
      expect(await zustellungLaufen(abh(), T0)).toEqual({ zugestellt: 1, fehlgeschlagen: 0 });
      const { ereignisZustellen } = await import('../src/ereignisse/zustellung.js');
      await ereignisZustellen(abh(), id ?? 0, T0);
      expect(gesendet).toHaveLength(1);
    });

    it('nach Ablauf der Frist nimmt der Takt eine liegengebliebene Beanspruchung wieder auf; die letzte wird als abgebrochen vermerkt', async () => {
      await regel([await slackKanal()]);
      await ausloesen();
      await pool.query(`UPDATE cockpit.ereignis_zustellung SET versuche = 1, naechster_versuch_am = $1`, [nach(2)]);
      expect(await zustellungLaufen(abh(), nach(1))).toEqual({ zugestellt: 0, fehlgeschlagen: 0 });
      expect(aufrufe).toHaveLength(0);
      expect(await zustellungLaufen(abh(), nach(3))).toEqual({ zugestellt: 1, fehlgeschlagen: 0 });

      await ereignisseAbraeumen(pool);
      await ausloesen(UPDATE, { ziel: 'abcdef999999' });
      await pool.query(`UPDATE cockpit.ereignis_zustellung SET versuche = ${String(ZUSTELL_VERSUCHE)}, naechster_versuch_am = $1 WHERE zustand = 'offen'`, [nach(2)]);
      expect(await zustellungLaufen(abh(), nach(3))).toEqual({ zugestellt: 0, fehlgeschlagen: 1 });
      expect((await zustellungen()).at(-1)).toMatchObject({ zustand: 'fehlgeschlagen', letzter_fehler: 'abgebrochen' });
    });

    it('die Datenbank verweigert das Zurückdrehen: Versuche sinken nicht, „fehlgeschlagen“ bleibt, „zugestellt“ bleibt', async () => {
      await regel([await slackKanal()]);
      await ausloesen();
      await pool.query(`UPDATE cockpit.ereignis_zustellung SET versuche = 2`);
      await expect(pool.query(`UPDATE cockpit.ereignis_zustellung SET versuche = 1`)).rejects.toThrow('ereignis_zustellung_nur_stand');
      await pool.query(`UPDATE cockpit.ereignis_zustellung SET zustand = 'fehlgeschlagen', letzter_fehler = 'slack-500'`);
      await expect(pool.query(`UPDATE cockpit.ereignis_zustellung SET zustand = 'offen'`)).rejects.toThrow('fehlgeschlagen');
      await expect(pool.query(`UPDATE cockpit.ereignis_zustellung SET zustand = 'zugestellt'`)).rejects.toThrow('ereignis_zustellung_nur_stand');
      await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.ereignis_zustellung')).rejects.toThrow('nie_loeschen');
    });

    it('ein Stand wird nur an einer noch offenen Zeile mit passendem Versuch gesetzt', async () => {
      await regel([await slackKanal()]);
      await ausloesen();
      const id = Number((await zeilen<{ id: string }>('SELECT id FROM cockpit.ereignis_zustellung'))[0]?.id);
      await pool.query(`UPDATE cockpit.ereignis_zustellung SET versuche = 2`);
      expect(await zustellStandSetzen(pool, id, 1, { zustand: 'zugestellt' })).toBe(false);
      expect((await zustellungen())[0]?.zustand).toBe('offen');
      expect(await zustellStandSetzen(pool, id, 2, { zustand: 'fehlgeschlagen', fehler: 'slack-500' })).toBe(true);
      expect(await zustellStandSetzen(pool, id, 2, { zustand: 'zugestellt' })).toBe(false);
      expect((await zustellungen())[0]?.zustand).toBe('fehlgeschlagen');
    });
  });

  describe('Persönliche Wege', () => {
    it('stellt dem Konto mit eingeschalteter Mail und Push zu, was es sehen darf, ohne Fachdaten', async () => {
      await aboSpeichern(pool, anna.id, ABO);
      await wegSetzen(pool, anna.id, UPDATE, 'mail', true);
      await wegSetzen(pool, anna.id, UPDATE, 'push', true);
      await ausloesen();
      expect((await zustellungen()).map((z) => [z.weg, z.ziel])).toEqual([['mail', anna.id], ['push', anna.id]]);
      expect(await zustellungLaufen(abh(), T0)).toEqual({ zugestellt: 2, fehlgeschlagen: 0 });
      expect(gesendet).toHaveLength(1);
      expect(gesendet[0]?.an).toBe('anna@example.org');
      expect(gesendet[0]?.betreff).toBe('Update verfügbar');
      expect(gesendet[0]?.text).toContain(`${BASIS_URL}/benachrichtigungen`);
      expect(gesendet[0]?.text).not.toContain('abcdef012345');
      expect(pushes).toHaveLength(1);
      expect(JSON.parse(pushes[0]?.rumpf ?? '{}')).toMatchObject({ titel: 'Cockpit', text: 'Update verfügbar' });
      expect(pushes[0]?.rumpf).not.toContain('abcdef012345');
    });

    it('legt einem Konto, das das Ereignis nicht sehen darf, nichts an, auch mit einer Zeile aus einem manipulierten Formular', async () => {
      await pool.query(`INSERT INTO cockpit.konto_weg (benutzer_id, schluessel, weg, aktiv) VALUES ($1, $2, 'mail', true)`, [bert.id, UPDATE]);
      await ausloesen();
      expect(await zustellungen()).toEqual([]);
    });

    it('prüft die Sichtbarkeit bei der Zustellung noch einmal: ohne das Recht „nicht-sichtbar“', async () => {
      const id = (await ausloesen()) ?? 0;
      await pool.query(`INSERT INTO cockpit.ereignis_zustellung (ereignis_id, weg, ziel) VALUES ($1, 'mail', $2)`, [id, bert.id]);
      expect(await zustellungLaufen(abh(), T0)).toEqual({ zugestellt: 0, fehlgeschlagen: 1 });
      expect((await zustellungen())[0]).toMatchObject({ zustand: 'fehlgeschlagen', letzter_fehler: 'nicht-sichtbar' });
      expect(gesendet).toHaveLength(0);
    });

    it('ein abgeschalteter Weg zählt nicht', async () => {
      await wegSetzen(pool, anna.id, UPDATE, 'mail', true);
      await wegSetzen(pool, anna.id, UPDATE, 'mail', false);
      await ausloesen();
      expect(await zustellungen()).toEqual([]);
    });

    it('Sicherheitsereignisse: die Mail an das betroffene Konto ist immer da, Push nur wenn eingeschaltet und nur für das eigene', async () => {
      await wegSetzen(pool, anna.id, 'kern.anmeldung-neu', 'push', true);
      await wegSetzen(pool, bert.id, 'kern.anmeldung-neu', 'push', true);
      await ausloesen('kern.anmeldung-neu', {}, anna.id);
      expect((await zustellungen()).map((z) => [z.weg, z.ziel])).toEqual([['mail', anna.id], ['push', anna.id]]);
    });

    it('die vertretende Person bekommt keinen Push über ihre eigenen Aktionen, wohl aber über Erteilen und Ende (Review M4)', async () => {
      await wegSetzen(pool, anna.id, 'kern.admin-vertretung', 'push', true);
      await ausloesen('kern.admin-vertretung', { aktion: 'einladung', rolle: 'betrieb_mitarbeiter' }, anna.id);
      await ausloesen('kern.admin-vertretung', { aktion: 'zuruecksetzen', konto: bert.id }, anna.id);
      expect((await zustellungen()).filter((z) => z.weg === 'push')).toEqual([]);

      await ausloesen('kern.admin-vertretung', { aktion: 'beendet', bis: 1 }, anna.id);
      expect((await zustellungen()).filter((z) => z.weg === 'push').map((z) => z.ziel)).toEqual([anna.id]);
    });

    it('Push: ohne Gerät „kein-geraet“, ohne VAPID „push-aus“, jeweils endgültig', async () => {
      await wegSetzen(pool, anna.id, UPDATE, 'push', true);
      await ausloesen();
      await ausloesen(UPDATE, { ziel: 'abcdef000002' });
      const ohnePush = abh();
      delete (ohnePush as { push?: unknown }).push;
      expect(await zustellungLaufen(ohnePush, T0)).toEqual({ zugestellt: 0, fehlgeschlagen: 2 });
      expect((await zustellungen()).map((z) => z.letzter_fehler)).toEqual(['push-aus', 'push-aus']);
      await ausloesen(UPDATE, { ziel: 'abcdef000003' });
      expect(await zustellungLaufen(abh(), T0)).toEqual({ zugestellt: 0, fehlgeschlagen: 1 });
      expect((await zustellungen()).at(-1)?.letzter_fehler).toBe('kein-geraet');
    });

    it('Mail ohne Mailversand: keine Zeile für persönliche Wege und Mail-Kanäle', async () => {
      await wegSetzen(pool, anna.id, UPDATE, 'mail', true);
      const mail = await kanalAnlegen(pool, tresor, { art: 'mail', name: 'Postfach', ziel: 'team@example.org', von: admin.id });
      await regel([mail]);
      await ereignisAusloesen(pool, { schluessel: UPDATE, daten: { ziel: 'abcdef012345' } }, KERN_KATALOG, { mail: false });
      expect(await zustellungen()).toEqual([]);
    });
  });
});
