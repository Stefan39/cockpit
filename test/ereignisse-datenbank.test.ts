/**
 * Ereignisse auslösen und speichern (COPI-259, E9) gegen die echte Datenbank: Speicher und Trigger, Mail-Zustellungen mit
 * Wiederholungsstand, die sechs Auslösestellen (Anmeldung, Faktor, Betreuer, Vertretung, Update, Freigabe) und die Glocke.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { rechteBerechnen, type Zugang } from '../src/auth/berechtigung.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { ereignisAusloesen } from '../src/ereignisse/ausloesen.js';
import { KERN_KATALOG } from '../src/ereignisse/kern-ereignisse.js';
import { freigabenZaehlen, freigabeOffenMelden, kernEreignisMelden, updateVerfuegbarMelden, zustellungenAbwarten, type MeldeUmgebung } from '../src/ereignisse/melden.js';
import { ereignisZustellen, sofortAbhaengigkeiten, ZUSTELL_VERSUCHE, zustellungLaufen } from '../src/ereignisse/zustellung.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';
import { benachrichtigungenLesen, benachrichtigungFilterAus } from '../src/posteingang/benachrichtigungen.js';
import { posteingangLesen } from '../src/posteingang/lesen.js';
import { jobAnlegen } from '../src/pipeline/queue.js';
import { repoConfigPruefen, repoConfigSpeichern } from '../src/pipeline/repo-config.js';
import { buildApp } from '../src/server/app.js';
import { cookieKopf, ereignisseAbraeumen, FORMULAR_KOPF, formular, kontenLoeschen, kontoEinrichten, totpCode, wieImBetrieb, type Konto } from './hilfen.js';
import { viewZugangErstellen } from '../src/module/view-zugang.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const JETZT = new Date('2026-12-16T09:30:00Z');
const LOG = { error: () => undefined };

describe.skipIf(!testDatenbankUrl)('Ereignisse (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let anna: Konto;
  let bert: Konto;
  let admin: Konto;
  const gesendet: Nachricht[] = [];
  let ausfall = false;

  const versand: Mailversand = {
    senden: (nachricht) => {
      if (ausfall) {
        return Promise.reject(new Error(`SMTP verweigert ${nachricht.an}`));
      }
      gesendet.push(nachricht);
      return Promise.resolve();
    },
  };
  const umgebung = (mitVersand = true): MeldeUmgebung => ({ pool, versand: mitVersand ? versand : undefined, jetzt: JETZT, log: LOG, betreiberInstanz: false });

  async function zeilen<T extends pg.QueryResultRow>(sql: string, werte: unknown[] = []): Promise<T[]> {
    return (await pool.query<T>(sql, werte)).rows;
  }
  const anzahl = async (schluessel: string): Promise<number> => Number((await zeilen<{ n: string }>('SELECT count(*)::text AS n FROM cockpit.ereignis WHERE schluessel = $1', [schluessel]))[0]?.n);

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, versand });
    anna = await kontoEinrichten(app, auth, { email: 'anna@example.org', passwort: PASSWORT, name: 'Anna', mitZweitemFaktor: true });
    bert = await kontoEinrichten(app, auth, { email: 'bert@example.org', passwort: PASSWORT, name: 'Bert', mitZweitemFaktor: true });
    admin = await kontoEinrichten(app, auth, { email: 'admin@example.org', passwort: PASSWORT, name: 'Admin', mitZweitemFaktor: true });
    await pool.query(`UPDATE cockpit."user" SET rolle = 'betriebs_admin' WHERE id = $1`, [admin.id]);
    await pool.query(`UPDATE cockpit."user" SET aktiviert_am = COALESCE(aktiviert_am, now()) WHERE id = $1`, [admin.id]);
  }, 90_000);

  beforeEach(async () => {
    gesendet.length = 0;
    ausfall = false;
    await ereignisseAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.posteingang_stand');
  });

  afterAll(async () => {
    await app.close();
    await kontenLoeschen(pool);
    await pool.end();
  });

  describe('Speicher', () => {
    it('speichert nichts und wirft nicht bei unbekanntem Schlüssel oder Freitext in den Daten', async () => {
      expect(await ereignisAusloesen(pool, { schluessel: 'gibt.es-nicht', betrifft: anna.id }, KERN_KATALOG)).toBeUndefined();
      expect(await ereignisAusloesen(pool, { schluessel: 'kern.faktor-geaendert', betrifft: anna.id, daten: { art: 'ein Satz' } }, KERN_KATALOG)).toBeUndefined();
      expect(await zeilen('SELECT 1 FROM cockpit.ereignis')).toHaveLength(0);
    });

    it('legt zum Sicherheitsereignis die Mail-Zustellung an das Konto an — mit der Konto-ID, nie der Adresse', async () => {
      const id = await ereignisAusloesen(pool, { schluessel: 'kern.faktor-geaendert', betrifft: anna.id, daten: { art: 'totp_entfernt' } }, KERN_KATALOG);
      const z = await zeilen<{ weg: string; ziel: string; zustand: string; versuche: number }>('SELECT weg, ziel, zustand, versuche FROM cockpit.ereignis_zustellung WHERE ereignis_id = $1', [id]);
      expect(z).toEqual([{ weg: 'mail', ziel: anna.id, zustand: 'offen', versuche: 0 }]);
    });

    it('schickt „Betreuer neu“ und die Vertretung an alle Betriebs-Admins, die Vertretung auch an die Person', async () => {
      const neu = await ereignisAusloesen(pool, { schluessel: 'kern.betreuer-neu', betrifft: anna.id }, KERN_KATALOG);
      expect((await zeilen<{ ziel: string }>('SELECT ziel FROM cockpit.ereignis_zustellung WHERE ereignis_id = $1', [neu])).map((z) => z.ziel)).toEqual([admin.id]);
      const vertretung = await ereignisAusloesen(pool, { schluessel: 'kern.admin-vertretung', betrifft: anna.id, daten: { aktion: 'erteilt', bis: 1_800_000_000 } }, KERN_KATALOG);
      expect((await zeilen<{ ziel: string }>('SELECT ziel FROM cockpit.ereignis_zustellung WHERE ereignis_id = $1 ORDER BY ziel', [vertretung])).map((z) => z.ziel).sort()).toEqual([admin.id, anna.id].sort());
    });

    it('legt ohne Mailversand keine Zustellung an, speichert das Ereignis aber', async () => {
      const id = await kernEreignisMelden(umgebung(false), { schluessel: 'kern.anmeldung-neu', betrifft: anna.id });
      expect(id).toBeDefined();
      expect(await zeilen('SELECT 1 FROM cockpit.ereignis_zustellung')).toHaveLength(0);
      expect(gesendet).toHaveLength(0);
    });

    it('verändert ein Ereignis nie und an der Zustellung nur den Stand', async () => {
      const id = await ereignisAusloesen(pool, { schluessel: 'kern.anmeldung-neu', betrifft: anna.id }, KERN_KATALOG);
      await expect(pool.query('UPDATE cockpit.ereignis SET schwere = $1 WHERE id = $2', ['info', id])).rejects.toThrow('ereignis_nur_anhaengen');
      await expect(pool.query(`UPDATE cockpit.ereignis_zustellung SET ziel = 'x' WHERE ereignis_id = $1`, [id])).rejects.toThrow('ereignis_zustellung_nur_stand');
      await expect(pool.query(`UPDATE cockpit.ereignis_zustellung SET weg = 'push' WHERE ereignis_id = $1`, [id])).rejects.toThrow('ereignis_zustellung_nur_stand');
      await pool.query(`UPDATE cockpit.ereignis_zustellung SET zustand = 'zugestellt', versuche = 1 WHERE ereignis_id = $1`, [id]);
      await expect(pool.query(`UPDATE cockpit.ereignis_zustellung SET zustand = 'offen' WHERE ereignis_id = $1`, [id])).rejects.toThrow('Zustellung bleibt zugestellt');
      await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.ereignis_zustellung')).rejects.toThrow('nie_loeschen');
      await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.ereignis')).rejects.toThrow('nie_loeschen');
    });

    it('lässt als letzten Fehler nur einen kurzen Code zu', async () => {
      const id = await ereignisAusloesen(pool, { schluessel: 'kern.anmeldung-neu', betrifft: anna.id }, KERN_KATALOG);
      await expect(pool.query(`UPDATE cockpit.ereignis_zustellung SET letzter_fehler = $2 WHERE ereignis_id = $1`, [id, 'SMTP verweigert anna@example.org'])).rejects.toThrow('ereignis_zustellung_fehler_code');
    });
  });

  describe('Zustellung per Mail', () => {
    it('wartet nicht auf einen hängenden Mailserver, und ein Fehler der Zustellung wird nie geworfen, nur gemeldet', async () => {
      let freigeben: (() => void) | undefined;
      const haengend: Mailversand = { senden: () => new Promise<void>((fertig) => (freigeben = fertig)) };
      const start = Date.now();
      const id = await kernEreignisMelden({ ...umgebung(), versand: haengend }, { schluessel: 'kern.anmeldung-neu', betrifft: anna.id });
      expect(id).toBeDefined();
      expect(Date.now() - start).toBeLessThan(2000);
      expect(await zeilen('SELECT zustand FROM cockpit.ereignis_zustellung')).toEqual([{ zustand: 'offen' }]);
      await vi.waitFor(() => expect(freigeben).toBeDefined());
      freigeben?.();
      await zustellungenAbwarten();

      const fehler: string[] = [];
      const kaputt = { query: (...argumente: Parameters<pg.Pool['query']>) => (String(argumente[0]).includes('FROM cockpit.ereignis_zustellung z') ? Promise.reject(new Error('Datenbank weg')) : (pool.query as (...a: unknown[]) => Promise<unknown>)(...argumente)) } as unknown as pg.Pool;
      await expect(kernEreignisMelden({ pool: kaputt, versand, jetzt: JETZT, betreiberInstanz: false, log: { error: (objekt) => fehler.push(objekt.grund) } }, { schluessel: 'kern.anmeldung-neu', betrifft: anna.id })).resolves.toBeDefined();
      await zustellungenAbwarten();
      expect(fehler).toEqual(['Datenbank weg']);
    });

    it('stellt sofort zu, schreibt den Text aus den Daten und hält „zugestellt“ fest', async () => {
      await kernEreignisMelden(umgebung(), { schluessel: 'kern.faktor-geaendert', betrifft: anna.id, daten: { art: 'ersatzcodes_erneuert' } });
      await zustellungenAbwarten();
      expect(gesendet).toHaveLength(1);
      expect(gesendet[0]?.an).toBe('anna@example.org');
      expect(gesendet[0]?.betreff).toBe('Neue Ersatzcodes für Ihren Cockpit-Zugang');
      const z = await zeilen<{ zustand: string; versuche: number; letzter_fehler: string | null }>('SELECT zustand, versuche, letzter_fehler FROM cockpit.ereignis_zustellung');
      expect(z).toEqual([{ zustand: 'zugestellt', versuche: 1, letzter_fehler: null }]);
    });

    it('lässt bei einem Fehler des Versands die Zeile offen, mit Code und nächstem Versuch, ohne Adresse', async () => {
      ausfall = true;
      const id = await kernEreignisMelden(umgebung(), { schluessel: 'kern.anmeldung-neu', betrifft: anna.id });
      expect(id).toBeDefined();
      await zustellungenAbwarten();
      const z = await zeilen<{ zustand: string; versuche: number; letzter_fehler: string; naechster_versuch_am: Date }>('SELECT zustand, versuche, letzter_fehler, naechster_versuch_am FROM cockpit.ereignis_zustellung');
      expect(z[0]).toMatchObject({ zustand: 'offen', versuche: 1, letzter_fehler: 'versand-fehler' });
      expect(z[0]?.naechster_versuch_am.getTime()).toBe(JETZT.getTime() + 60_000);
      expect(JSON.stringify(z)).not.toContain('example.org');
    });

    it('vermerkt nach dem letzten erlaubten Versuch „fehlgeschlagen“ und stellt nicht mehr zu', async () => {
      ausfall = true;
      const id = (await kernEreignisMelden(umgebung(), { schluessel: 'kern.anmeldung-neu', betrifft: anna.id })) ?? 0;
      await zustellungenAbwarten();
      const takt = sofortAbhaengigkeiten(pool, versand, LOG);
      await zustellungLaufen(takt, new Date(JETZT.getTime() + 60_000));
      await zustellungLaufen(takt, new Date(JETZT.getTime() + 6 * 60_000));
      const z = await zeilen<{ zustand: string; versuche: number; letzter_fehler: string }>('SELECT zustand, versuche, letzter_fehler FROM cockpit.ereignis_zustellung');
      expect(z).toEqual([{ zustand: 'fehlgeschlagen', versuche: ZUSTELL_VERSUCHE, letzter_fehler: 'versand-fehler' }]);
      expect(await zustellungLaufen(takt, new Date(JETZT.getTime() + 60 * 60_000))).toEqual({ zugestellt: 0, fehlgeschlagen: 0 });
      expect(id).toBeGreaterThan(0);
    });

    it('vermerkt eine Zustellung an ein unbekanntes Konto sofort als „fehlgeschlagen“ mit dem Code „kein-ziel“', async () => {
      const id = (await ereignisAusloesen(pool, { schluessel: 'kern.anmeldung-neu', betrifft: bert.id }, KERN_KATALOG, { mail: false })) ?? 0;
      await pool.query(`INSERT INTO cockpit.ereignis_zustellung (ereignis_id, weg, ziel) VALUES ($1, 'mail', 'gibt-es-nicht')`, [id]);
      await ereignisZustellen(sofortAbhaengigkeiten(pool, versand, LOG), id, JETZT);
      expect(await zeilen('SELECT zustand, letzter_fehler FROM cockpit.ereignis_zustellung WHERE ereignis_id = $1', [id])).toEqual([{ zustand: 'fehlgeschlagen', letzter_fehler: 'kein-ziel' }]);
      expect(gesendet).toHaveLength(0);
    });
  });

  describe('Auslösestellen', () => {
    async function anmelden(email: string, konto: Konto): Promise<string> {
      const schritt1 = await app.inject({ method: 'POST', url: '/anmelden', headers: FORMULAR_KOPF, payload: formular({ email, passwort: PASSWORT }) });
      const zwischen = cookieKopf(schritt1.headers['set-cookie']);
      const schritt2 = await app.inject({ method: 'POST', url: '/anmelden/code', headers: { ...FORMULAR_KOPF, cookie: zwischen }, payload: formular({ code: await totpCode(auth, konto.geheimnis) }) });
      expect(schritt2.statusCode).toBe(303);
      return cookieKopf(schritt2.headers['set-cookie']);
    }

    it('löst anmeldung-neu bei erfolgreicher Anmeldung genau einmal aus, nicht bei einer Sitzungserneuerung', async () => {
      const cookie = await anmelden('anna@example.org', anna);
      expect(await anzahl('kern.anmeldung-neu')).toBe(1);
      await app.inject({ method: 'GET', url: '/', headers: { cookie } });
      await app.inject({ method: 'GET', url: '/sicherheit', headers: { cookie } });
      await zustellungenAbwarten();
      expect(await anzahl('kern.anmeldung-neu')).toBe(1);
      expect((await zeilen<{ betrifft: string }>('SELECT betrifft FROM cockpit.ereignis'))[0]?.betrifft).toBe(anna.id);
      expect(gesendet.filter((m) => m.betreff === 'Neue Anmeldung in Ihrem Cockpit-Zugang').map((m) => m.an)).toEqual(['anna@example.org']);
    });

    it('löst anmeldung-neu auch bei einer Anmeldung nur mit Passwort aus (Konto ohne zweiten Faktor), und beim ersten Faktor faktor-geaendert', async () => {
      const ohne = await kontoEinrichten(app, auth, { email: 'ohne@example.org', passwort: PASSWORT, name: 'Ohne', mitZweitemFaktor: false });
      const schritt = await app.inject({ method: 'POST', url: '/anmelden', headers: FORMULAR_KOPF, payload: formular({ email: 'ohne@example.org', passwort: PASSWORT }) });
      expect(schritt.statusCode).toBe(303);
      await zustellungenAbwarten();
      expect(await zeilen('SELECT schluessel, betrifft FROM cockpit.ereignis')).toEqual([{ schluessel: 'kern.anmeldung-neu', betrifft: ohne.id }]);
      expect(gesendet.map((m) => m.an)).toEqual(['ohne@example.org']);

      await kontoEinrichten(app, auth, { email: 'neu@example.org', passwort: PASSWORT, name: 'Neu', mitZweitemFaktor: true });
      await zustellungenAbwarten();
      expect(await zeilen(`SELECT daten FROM cockpit.ereignis WHERE schluessel = 'kern.faktor-geaendert'`)).toEqual([{ daten: { art: 'totp_hinzugefuegt' } }]);
      expect(gesendet.map((m) => m.betreff)).toContain('Authenticator-App für Ihren Cockpit-Zugang eingerichtet');
    });

    it('löst bei falschem Code keine Anmeldung aus', async () => {
      const schritt1 = await app.inject({ method: 'POST', url: '/anmelden', headers: FORMULAR_KOPF, payload: formular({ email: 'anna@example.org', passwort: PASSWORT }) });
      await app.inject({ method: 'POST', url: '/anmelden/code', headers: { ...FORMULAR_KOPF, cookie: cookieKopf(schritt1.headers['set-cookie']) }, payload: formular({ code: '000000' }) });
      expect(await anzahl('kern.anmeldung-neu')).toBe(0);
    });

    it('meldet update-verfuegbar nur beim Wechsel des Ziels, nicht je Abruf', async () => {
      const ziel = (zeichen: string): string => `sha256:${zeichen.repeat(64)}`;
      await updateVerfuegbarMelden(umgebung(), ziel('a'));
      await updateVerfuegbarMelden(umgebung(), ziel('a'));
      expect(await anzahl('kern.update-verfuegbar')).toBe(1);
      await updateVerfuegbarMelden(umgebung(), ziel('b'));
      await updateVerfuegbarMelden(umgebung(), ziel('b'));
      expect(await anzahl('kern.update-verfuegbar')).toBe(2);
      await updateVerfuegbarMelden(umgebung(), 'kein-digest');
      expect(await anzahl('kern.update-verfuegbar')).toBe(2);
      expect(gesendet).toHaveLength(0);
    });

    describe('freigabe-offen', () => {
      async function anfragen(ticket: string): Promise<void> {
        const job = await jobAnlegen(pool, { ticketKey: ticket, repo: 'Stefan39/cockpit', kind: 'implement' }, JETZT);
        if (job.art !== 'angelegt') {
          throw new Error('Job nicht angelegt');
        }
        await pool.query("INSERT INTO cockpit.pipeline_job_event (job_id, runner, ts, type, data) VALUES ($1, 'r', $2, 'merge.approval_requested', '{}')", [job.job.id, JETZT]);
      }

      beforeEach(async () => {
        await pool.query('TRUNCATE cockpit.pipeline_usage, cockpit.pipeline_job_event, cockpit.pipeline_job, cockpit.pipeline_provider_state, cockpit.pipeline_repo_config');
        const config = repoConfigPruefen('repo: Stefan39/cockpit\nquelle: github\n');
        if (!config.ok) {
          throw new Error(config.grund);
        }
        await repoConfigSpeichern(pool, config.wert, JETZT);
      });

      it('meldet nur, wenn die Zahl gegenüber vorher steigt', async () => {
        const vorher = await freigabenZaehlen(pool);
        expect(vorher).toBe(0);
        await freigabeOffenMelden(umgebung(), vorher);
        expect(await anzahl('kern.freigabe-offen')).toBe(0);
        await anfragen('COPI-1');
        await freigabeOffenMelden(umgebung(), vorher);
        expect(await anzahl('kern.freigabe-offen')).toBe(1);
        expect((await zeilen<{ daten: { anzahl: number } }>('SELECT daten FROM cockpit.ereignis'))[0]?.daten).toEqual({ anzahl: 1 });
        await freigabeOffenMelden(umgebung(), 1);
        await freigabeOffenMelden(umgebung(), 5);
        await freigabeOffenMelden(umgebung(), undefined);
        expect(await anzahl('kern.freigabe-offen')).toBe(1);
      });
    });
  });

  describe('Glocke', () => {
    const zugangVon = (konto: Konto): Zugang => ({
      angemeldet: true,
      rolle: 'betrieb_mitarbeiter',
      zweiterFaktorAktiv: true,
      benutzerId: konto.id,
      rechte: rechteBerechnen({ rolle: 'betrieb_mitarbeiter', zweiterFaktorAktiv: true, betreiberInstanz: false }),
      betreiberInstanz: false,
    });
    const liste = async (konto: Konto) => (await benachrichtigungenLesen(pool, viewZugangErstellen({ kern: pool }), zugangVon(konto), benachrichtigungFilterAus({}, JETZT), new Date(JETZT.getTime() + 60_000))).filter((eintrag) => eintrag.href === '/sicherheit');

    it('zeigt die eigene neue Anmeldung, die fremde nicht', async () => {
      await kernEreignisMelden(umgebung(false), { schluessel: 'kern.anmeldung-neu', betrifft: anna.id });
      expect((await liste(anna)).map((eintrag) => eintrag.titel)).toEqual(['Neue Anmeldung']);
      expect(await liste(bert)).toHaveLength(0);
    });

    it('zählt das Ungelesene in der Glocke und markiert es mit dem Lesestand der Meldungen', async () => {
      const stand = new Date(JETZT.getTime() - 60_000);
      await pool.query(`INSERT INTO cockpit.posteingang_stand (benutzer_id, quelle, gelesen_bis) VALUES ($1, 'meldungen', $2)`, [anna.id, stand]);
      await pool.query(`INSERT INTO cockpit.ereignis (schluessel, schwere, betrifft, ausgeloest_am) VALUES ('kern.anmeldung-neu', 'sicherheit', $1, $2)`, [anna.id, JETZT]);
      const posteingang = await posteingangLesen(pool, viewZugangErstellen({ kern: pool }), zugangVon(anna), new Date(JETZT.getTime() + 60_000));
      expect(posteingang?.zahlen.meldung).toBe(1);
      expect(posteingang?.eintraege[0]).toMatchObject({ titel: 'Neue Anmeldung', herkunft: 'Sicherheit', href: '/sicherheit' });
      await pool.query(`UPDATE cockpit.posteingang_stand SET gelesen_bis = $2 WHERE benutzer_id = $1`, [anna.id, new Date(JETZT.getTime() + 1000)]);
      expect((await posteingangLesen(pool, viewZugangErstellen({ kern: pool }), zugangVon(anna), new Date(JETZT.getTime() + 60_000)))?.zahlen.meldung).toBe(0);
    });

    it('zeigt von der Vertretung nur das Eigene (erteilt), nicht ihre Aktionen', async () => {
      await kernEreignisMelden(umgebung(false), { schluessel: 'kern.admin-vertretung', betrifft: anna.id, daten: { aktion: 'erteilt', bis: 1_800_000_000 } });
      await kernEreignisMelden(umgebung(false), { schluessel: 'kern.admin-vertretung', betrifft: anna.id, daten: { aktion: 'einladung', rolle: 'betrieb_mitarbeiter' } });
      expect((await liste(anna)).map((eintrag) => eintrag.titel)).toEqual(['Admin-Vertretung erteilt']);
    });
  });

  it('hält in den Tabellen keine Adresse, kein Token und keinen Freitext', async () => {
    await kernEreignisMelden(umgebung(), { schluessel: 'kern.anmeldung-neu', betrifft: anna.id });
    await kernEreignisMelden(umgebung(), { schluessel: 'kern.faktor-geaendert', betrifft: anna.id, daten: { art: 'passkey_hinzugefuegt' } });
    const inhalt = JSON.stringify([...(await zeilen('SELECT * FROM cockpit.ereignis')), ...(await zeilen('SELECT * FROM cockpit.ereignis_zustellung'))]);
    expect(inhalt).not.toContain('@');
    expect(inhalt).not.toContain('example.org');
  });
});
