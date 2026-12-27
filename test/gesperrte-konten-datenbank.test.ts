/**
 * Gesperrte Konten bekommen nichts mehr (COPI-279), gegen die echte Datenbank: aktiv gewesen und ohne zweiten Faktor heißt
 * keine Sicherheitsmail, keine Mail zum Chat und kein Push, auch nicht für schon Wartendes. Und `entsperren` am Server
 * benachrichtigt wie der Knopf unter Betriebs-Admins.
 *
 * Läuft nur mit `TEST_DATABASE_URL` und räumt dort `cockpit."user"` ab. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { faktorZuruecksetzen } from '../src/auth/benutzer-bearbeiten-speicher.js';
import { anAbosZustellen, vapidErzeugen, type PushKonfiguration, type Versender } from '../src/chat/push.js';
import { assistentKanal, nachrichtAnlegen } from '../src/chat/nachricht-speicher.js';
import { chatMailVermerken, zweitkanalKandidaten } from '../src/chat/zweitkanal-speicher.js';
import { cliAusfuehren } from '../src/cli/befehle.js';
import { ereignisAusloesen, type NeuesEreignis } from '../src/ereignisse/ausloesen.js';
import { wegSetzen } from '../src/ereignisse/kanal-speicher.js';
import { KERN_KATALOG } from '../src/ereignisse/kern-ereignisse.js';
import { zustellungLaufen } from '../src/ereignisse/zustellung.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';
import { chatLeeren, ereignisseAbraeumen, kanaeleAbraeumen, kontenLoeschen, kontoOhneSitzung } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const BASIS_URL = 'http://localhost:3000';
const PAAR = vapidErzeugen();
const PUSH: PushKonfiguration = { oeffentlich: PAAR.oeffentlich, privat: PAAR.privat, kontakt: 'mailto:cockpit@localhost' };
const BETREFF = 'Zugang eines Betriebs-Admins wurde wiederhergestellt';

describe.skipIf(!testDatenbankUrl)('Gesperrte Konten (echte Datenbank)', () => {
  let pool: pg.Pool;
  const gesendet: Nachricht[] = [];
  const pushes: string[] = [];
  const logZeilen: string[] = [];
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
  const versender: Versender = (abo) => {
    pushes.push(abo.endpoint);
    return Promise.resolve({});
  };
  const log = { error: (objekt: object, meldung: string) => logZeilen.push(`${meldung} ${JSON.stringify(objekt)}`), warn: (objekt: object, meldung: string) => logZeilen.push(`${meldung} ${JSON.stringify(objekt)}`) };

  /** Sperrt, ohne sonst etwas anzurühren: nur der zweite Faktor fehlt, Push-Abo und Wartendes bleiben stehen. */
  const sperren = (id: string) => pool.query('UPDATE cockpit."user" SET "twoFactorEnabled" = false WHERE id = $1', [id]);

  const abo = (id: string) =>
    pool.query(`INSERT INTO cockpit.push_abo (benutzer_id, endpoint, schluessel_p256dh, schluessel_auth) VALUES ($1, 'https://push.example.com/' || $1, 'p', 'a')`, [id]);

  const abgemeldet = async (id: string): Promise<boolean[]> =>
    (await pool.query<{ ab: boolean }>('SELECT abgemeldet_am IS NOT NULL AS ab FROM cockpit.push_abo WHERE benutzer_id = $1', [id])).rows.map((zeile) => zeile.ab);

  const ausloesen = (schluessel: NeuesEreignis['schluessel'], betrifft: string, daten: Record<string, string> = {}) =>
    ereignisAusloesen(pool, { schluessel, betrifft, daten }, KERN_KATALOG);

  const zustellungen = async () =>
    (await pool.query<{ weg: string; ziel: string; zustand: string; letzter_fehler: string | null }>('SELECT weg, ziel, zustand, letzter_fehler FROM cockpit.ereignis_zustellung ORDER BY weg, ziel')).rows;

  const takt = (inMinuten = 0) => zustellungLaufen({ pool, versand, senden: () => Promise.resolve(new Response('ok')), zeitlimitMs: 1000, basisUrl: BASIS_URL, push: { konfiguration: PUSH, versender }, log }, new Date(Date.now() + inMinuten * 60_000));

  async function entsperren(konto: string, mitVersand = true) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await cliAusfuehren(['entsperren', '--konto', `${konto}@example.org`], {
      pool,
      basisUrl: BASIS_URL,
      ausgabe: (text) => stdout.push(text),
      fehlerausgabe: (text) => stderr.push(text),
      ...(mitVersand ? { versand } : {}),
    });
    const token = /zugang-wiederherstellen\/([A-Za-z0-9_-]+)/.exec(stdout.join('\n'))?.[1] ?? '';
    return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n'), token };
  }

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
  });

  async function leeren(): Promise<void> {
    await ereignisseAbraeumen(pool);
    await kanaeleAbraeumen(pool);
    await chatLeeren(pool);
    await pool.query('DELETE FROM cockpit.push_abo');
    await pool.query('DELETE FROM cockpit.zugang_wiederherstellung');
    await kontenLoeschen(pool);
  }

  beforeEach(async () => {
    gesendet.length = 0;
    pushes.length = 0;
    logZeilen.length = 0;
    mailAusfall = false;
    await leeren();
    await kontoOhneSitzung(pool, 'chef', 'betriebs_admin');
    await kontoOhneSitzung(pool, 'zwei', 'betriebs_admin');
    await kontoOhneSitzung(pool, 'gesperrt', 'betriebs_admin', false);
    await kontoOhneSitzung(pool, 'mitarbeit', 'betrieb_mitarbeiter');
  });

  afterAll(async () => {
    await leeren();
    await pool.end();
  });

  describe('Sicherheitsmail', () => {
    it('geht an alle Betriebs-Admins nur mit zweitem Faktor', async () => {
      await ausloesen('kern.admin-vertretung', 'mitarbeit', { aktion: 'admin-entfernt' });

      expect((await zustellungen()).map((zeile) => zeile.ziel)).toEqual(['chef', 'zwei']);
    });

    it('geht nicht an das gesperrte Konto selbst, wohl aber an eines, das noch nie einen Faktor hatte', async () => {
      await pool.query(`UPDATE cockpit."user" SET aktiviert_am = NULL, "twoFactorEnabled" = false WHERE id = 'mitarbeit'`);

      await ausloesen('kern.faktor-geaendert', 'gesperrt', { art: 'totp_entfernt' });
      await ausloesen('kern.anmeldung-neu', 'mitarbeit');

      expect((await zustellungen()).map((zeile) => zeile.ziel)).toEqual(['mitarbeit']);
    });

    it('geht nicht mehr hinaus, wenn das Konto gesperrt wird, während sie wartet (Review Focus 4)', async () => {
      await ausloesen('kern.anmeldung-neu', 'chef');
      await sperren('chef');

      await takt();

      expect(gesendet).toEqual([]);
      expect(await zustellungen()).toEqual([{ weg: 'mail', ziel: 'chef', zustand: 'fehlgeschlagen', letzter_fehler: 'kein-ziel' }]);
    });
  });

  describe('die eine Ausnahme: zweiter Faktor zurückgesetzt', () => {
    const zuruecksetzenMelden = (betrifft = 'mitarbeit') => ausloesen('kern.faktor-geaendert', betrifft, { art: 'zurueckgesetzt' });
    const entfernen = (id: string) =>
      pool.query(`UPDATE cockpit."user" SET geloescht_am = now(), geloescht_von = 'chef', geloescht_email = email, email = 'geloescht-' || id || '@geloescht.invalid' WHERE id = $1`, [id]);

    it('mailt dem gesperrten Konto selbst, auch erst beim späteren Versuch', async () => {
      await sperren('mitarbeit');
      mailAusfall = true;
      await zuruecksetzenMelden();
      await takt();
      expect(gesendet).toEqual([]);
      mailAusfall = false;

      await takt(2);

      expect(gesendet.map((mail) => [mail.an, mail.betreff])).toEqual([['mitarbeit@example.org', 'Zweiter Faktor Ihres Cockpit-Zugangs zurückgesetzt']]);
    });

    it('gilt für kein anderes Ereignis an dasselbe Konto', async () => {
      await sperren('mitarbeit');

      await ausloesen('kern.anmeldung-neu', 'mitarbeit');
      await ausloesen('kern.faktor-geaendert', 'mitarbeit', { art: 'passwort_geaendert' });

      expect(await zustellungen()).toEqual([]);
    });

    it('gilt beim Zustellen nur für das betroffene Konto, nicht für einen gesperrten Mitempfänger', async () => {
      await sperren('mitarbeit');
      const id = await zuruecksetzenMelden();
      await pool.query(`INSERT INTO cockpit.ereignis_zustellung (ereignis_id, weg, ziel) VALUES ($1, 'mail', 'gesperrt')`, [id]);

      await takt();

      expect(gesendet.map((mail) => mail.an)).toEqual(['mitarbeit@example.org']);
      expect((await zustellungen()).map((zeile) => [zeile.ziel, zeile.letzter_fehler])).toEqual([['gesperrt', 'kein-ziel'], ['mitarbeit', null]]);
    });

    it('gilt nicht für Push', async () => {
      await abo('mitarbeit');
      await wegSetzen(pool, 'mitarbeit', 'kern.faktor-geaendert', 'push', true);
      await zuruecksetzenMelden();
      await sperren('mitarbeit');

      await takt();

      expect(pushes).toEqual([]);
    });

    it('erreicht ein entferntes Konto nie, auch nicht, wenn es erst nach dem Auslösen entfernt wird', async () => {
      await sperren('mitarbeit');
      await zuruecksetzenMelden();
      await entfernen('mitarbeit');

      await takt();
      await zuruecksetzenMelden();
      await takt();

      expect(gesendet).toEqual([]);
      expect((await zustellungen()).map((zeile) => zeile.letzter_fehler)).toEqual(['kein-ziel']);
    });
  });

  describe('Push', () => {
    it('geht nicht mehr hinaus, wenn das Konto gesperrt wird, während er wartet (Review Focus 4)', async () => {
      await abo('chef');
      await wegSetzen(pool, 'chef', 'kern.anmeldung-neu', 'push', true);
      await ereignisAusloesen(pool, { schluessel: 'kern.anmeldung-neu', betrifft: 'chef' }, KERN_KATALOG, { mail: false });
      expect(await zustellungen()).toHaveLength(1);
      await sperren('chef');

      await takt();

      expect(pushes).toEqual([]);
      expect((await zustellungen()).map((zeile) => zeile.zustand)).toEqual(['fehlgeschlagen']);
    });

    it('geht an kein Gerät eines gesperrten Kontos, auch wenn dessen Abo noch steht', async () => {
      await abo('gesperrt');
      await abo('chef');
      const zustellen = (id: string) => anAbosZustellen({ pool, konfiguration: PUSH, versender, log }, id, '{}', 'high');

      expect([await zustellen('gesperrt'), await zustellen('chef')]).toEqual([0, 1]);
      expect(pushes).toEqual(['https://push.example.com/chef']);
    });

    it.each([
      ['die Oberfläche', () => faktorZuruecksetzen(pool, 'mitarbeit', { id: 'chef', erlaubt: () => true }, new Date())],
      ['den Server', () => entsperren('mitarbeit')],
    ])('wird abgemeldet beim Sperren über %s', async (_name, weg) => {
      await abo('mitarbeit');
      await abo('chef');

      await weg();

      expect([await abgemeldet('mitarbeit'), await abgemeldet('chef')]).toEqual([[true], [false]]);
    });
  });

  describe('Mail zum Chat (Zweitkanal)', () => {
    const spaeter = () => new Date(Date.now() + 60 * 60 * 1000);

    async function dringendFuerChef() {
      const kanalId = (await assistentKanal(pool, 'chef')).id;
      return nachrichtAnlegen(pool, { kanalId, absenderArt: 'system', inhalt: 'Platte voll', dringend: true });
    }

    it('wählt ein gesperrtes Konto nicht aus', async () => {
      await dringendFuerChef();
      expect(await zweitkanalKandidaten(pool, spaeter())).toHaveLength(1);
      await sperren('chef');

      expect(await zweitkanalKandidaten(pool, spaeter())).toEqual([]);
    });

    it('vermerkt und adressiert nichts, wenn zwischen Auswahl und Versand gesperrt wird', async () => {
      const nachricht = await dringendFuerChef();
      await sperren('chef');
      const client = await pool.connect();
      try {
        expect(await chatMailVermerken(client, { benutzerId: 'chef', nachrichtIds: [nachricht.id] }, spaeter())).toEqual({ anzahl: 0, email: undefined });
      } finally {
        client.release();
      }
    });
  });

  describe('entsperren am Server', () => {
    const empfaenger = () => gesendet.map((mail) => mail.an).sort();

    it('schickt für einen Betriebs-Admin allen anderen mit Zugang die Sicherheitsmail, ohne Link', async () => {
      await abo('zwei');

      const lauf = await entsperren('zwei');

      expect([lauf.code, lauf.stderr]).toEqual([0, '']);
      expect(lauf.token).not.toBe('');
      expect(empfaenger()).toEqual(['chef@example.org']);
      expect(gesendet[0]?.betreff).toBe(BETREFF);
      for (const mail of gesendet) {
        expect(`${mail.text} ${mail.html ?? ''}`).not.toContain(lauf.token);
        expect(`${mail.text} ${mail.html ?? ''}`).not.toContain('zugang-wiederherstellen');
      }
    });

    it.each(['betrieb_mitarbeiter', 'betreuer'])('benachrichtigt bei der Rolle %s niemanden und warnt nicht vor fehlender Mail', async (rolle) => {
      await pool.query('UPDATE cockpit."user" SET rolle = $1 WHERE id = $2', [rolle, 'mitarbeit']);

      const lauf = await entsperren('mitarbeit');

      expect(lauf.code).toBe(0);
      expect(lauf.stderr).not.toMatch(/Sicherheitsmail/);
      expect(gesendet).toEqual([]);
      expect((await pool.query('SELECT 1 FROM cockpit.ereignis')).rowCount).toBe(0);
    });

    it('sagt ohne Mailversand auf stderr, dass niemand benachrichtigt wurde', async () => {
      const lauf = await entsperren('zwei', false);

      expect(lauf.code).toBe(0);
      expect(lauf.token).not.toBe('');
      expect(lauf.stderr).toMatch(/Kein Mailversand.*niemand.*Sicherheitsmail/);
    });

    it('sagt ohne Empfänger auf stderr, dass niemand benachrichtigt wurde', async () => {
      await sperren('chef');

      const lauf = await entsperren('zwei');

      expect(lauf.code).toBe(0);
      expect(lauf.token).not.toBe('');
      expect(lauf.stderr).toMatch(/Kein Betriebs-Admin mit Zugang.*niemand.*Sicherheitsmail/);
      expect(gesendet).toEqual([]);
    });

    it('bleibt entsperrt, wenn die Mail scheitert, und sagt das ohne Adresse und Token', async () => {
      mailAusfall = true;

      const lauf = await entsperren('zwei');

      expect(lauf.code).toBe(0);
      expect(lauf.stderr).toMatch(/1 von 1 Betriebs-Admins.*Sicherheitsmail bisher nicht bekommen/);
      // Auch eine endgültig gescheiterte Zustellung: deshalb verspricht der Hinweis keinen neuen Versuch.
      expect(lauf.stderr).not.toMatch(/versucht es erneut/);
      expect(lauf.stderr).not.toContain('@example.org');
      expect(lauf.stderr).not.toContain(lauf.token);
      expect((await pool.query(`SELECT 1 FROM cockpit."user" WHERE id = 'zwei' AND NOT cockpit.zweiter_faktor_aktiv("user".*)`)).rowCount).toBe(1);
    });
  });
});
