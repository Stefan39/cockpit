/**
 * Betriebs-Admins entfernen (COPI-279), im Speicher und über beide Seiten mit echten Sitzungen gegen die echte Datenbank.
 *
 * Sicherheitskritisch: Ein Betriebs-Admin entfernt einen anderen, die Betreuung auf ihrer eigenen Seite. Danach bekommt und
 * kann die Person nichts mehr: Sitzungen und Push weg, ihre offenen Einladungen verfallen. Es bleibt immer ein Betriebs-Admin
 * mit zweitem Faktor, außer der Hauptbetreuer der Betreiber-Instanz handelt.
 *
 * Läuft nur mit `TEST_DATABASE_URL` und räumt dort `cockpit."user"` und `cockpit.einladung` ab. Niemals gegen eine
 * Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { adminEntfernen } from '../src/auth/admin-entfernen.js';
import { faktorZuruecksetzen, kontoEntfernen, type Handelnder } from '../src/auth/benutzer-bearbeiten-speicher.js';
import type { Rolle } from '../src/auth/berechtigung.js';
import { einladungHinfaellig } from '../src/auth/betriebs-admin-einladung.js';
import { eigeneRolleAnlegen } from '../src/auth/eigene-rollen-speicher.js';
import { emailLinkEinloesen, emailLinkPruefen } from '../src/auth/email-aenderung.js';
import { tokenHashen } from '../src/auth/einmal-token.js';
import { kontoEntsperren, wiederherstellungEinloesen, wiederherstellungPruefen } from '../src/auth/entsperrung.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { zustellungenAbwarten } from '../src/ereignisse/melden.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';
import { buildApp } from '../src/server/app.js';
import { SEITE_BESTAETIGEN, siegelAus, sitzungAltern } from './bestaetigung-hilfen.js';
import { bisWartend, chatLeeren, cookieKopf, ereignisseAbraeumen, FORMULAR_KOPF, formular, kontenLoeschen, kontoEinrichten, kontoOhneSitzung, protokollMarke, protokollSeit, totpCode } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const HERKUNFT = { host: 'localhost:3000', origin: BASIS_URL };
const SEITE = '/verwaltung/system/betriebs-admins';
const LETZTER = 'Das ist der letzte Betriebs-Admin mit Zugang. Laden Sie zuerst einen weiteren ein.';
const BETREFF = 'Betriebs-Admin entfernt';

type Wer = 'betreuer' | 'admin' | 'mitarbeiter';

describe.skipIf(!testDatenbankUrl)('Betriebs-Admins entfernen (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let appBetreiber: FastifyInstance;
  let appOhneMail: FastifyInstance;
  const gesendet: Nachricht[] = [];
  const cookies: Record<Wer, string> = { betreuer: '', admin: '', mitarbeiter: '' };
  const ids: Record<Wer, string> = { betreuer: '', admin: '', mitarbeiter: '' };
  const geheimnisse: Record<Wer, string> = { betreuer: '', admin: '', mitarbeiter: '' };

  const versand: Mailversand = {
    senden: (nachricht) => {
      gesendet.push(nachricht);
      return Promise.resolve();
    },
  };

  const konto = (id: string, rolle: Rolle, faktor = true): Promise<void> => kontoOhneSitzung(pool, id, rolle, faktor);

  async function einladung(email: string, von: string, rolle = 'betrieb_mitarbeiter'): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>(
      `INSERT INTO cockpit.einladung (email, token_hash, eingeladen_von, ablauf_am, rolle)
       VALUES ($1, encode(sha256(convert_to($1, 'UTF8')), 'hex'), $2, now() + interval '1 hour', $3) RETURNING id::text AS id`,
      [email, von, rolle],
    );
    return Number(ergebnis.rows[0]?.id);
  }

  const offeneEinladungen = async (): Promise<string[]> =>
    (await pool.query<{ email: string }>('SELECT email FROM cockpit.einladung WHERE verbraucht_am IS NULL ORDER BY email')).rows.map((zeile) => zeile.email);

  const geloescht = async (id: string): Promise<boolean> =>
    (await pool.query<{ weg: boolean }>('SELECT geloescht_am IS NOT NULL AS weg FROM cockpit."user" WHERE id = $1', [id])).rows[0]?.weg === true;

  /** Wie die Route: an der gesperrten Zeile ist nur ein Betriebs-Admin erlaubt. */
  const als = (id: string): Handelnder => ({ id, erlaubt: (ziel) => ziel.rolle === 'betriebs_admin' && ziel.id !== id });

  const entfernen = (zielId: string, von: string, ausnahme = false) => adminEntfernen(pool, zielId, als(von), { ausnahme });

  /** Der Mitarbeiter als weitere Betreuer-Person, bis `danach` zurückstellt. */
  async function alsWeitereBetreuung(danach: (id: string) => Promise<void>): Promise<void> {
    const id = ids.mitarbeiter;
    await pool.query(`UPDATE cockpit."user" SET rolle = 'betreuer', betreuer_art = 'weitere' WHERE id = $1`, [id]);
    await pool.query('INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von) VALUES ($1, $2)', [id, ids.betreuer]);
    try {
      await danach(id);
    } finally {
      await pool.query('DELETE FROM cockpit.betreuer_person WHERE benutzer_id = $1', [id]);
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter', betreuer_art = NULL WHERE id = $1`, [id]);
    }
  }

  /** Nur diese Betriebs-Admins haben Zugang; alle anderen verlieren den Faktor, bis `danach` zurückstellt. */
  async function nurMitFaktor(behalten: readonly string[], danach: () => Promise<void>): Promise<void> {
    const vorher = await pool.query<{ id: string }>(
      `UPDATE cockpit."user" SET "twoFactorEnabled" = false WHERE rolle = 'betriebs_admin' AND "twoFactorEnabled" AND NOT id = ANY($1) RETURNING id`,
      [behalten],
    );
    try {
      await danach();
    } finally {
      await pool.query('UPDATE cockpit."user" SET "twoFactorEnabled" = true WHERE id = ANY($1)', [vorher.rows.map((zeile) => zeile.id)]);
    }
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await chatLeeren(pool);
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, versand });
    appBetreiber = buildApp({ nodeEnv: 'test', betreiberInstanz: true }, { auth, pool, basisUrl: BASIS_URL, versand });
    appOhneMail = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    await app.ready();
    const rollen: Record<Wer, Rolle> = { betreuer: 'betreuer', admin: 'betriebs_admin', mitarbeiter: 'betrieb_mitarbeiter' };
    for (const wer of Object.keys(cookies) as Wer[]) {
      const neu = await kontoEinrichten(appOhneMail, auth, { email: `${wer}@example.org`, passwort: PASSWORT, name: wer, mitZweitemFaktor: true });
      cookies[wer] = neu.cookie;
      ids[wer] = neu.id;
      geheimnisse[wer] = neu.geheimnis;
      await pool.query('UPDATE cockpit."user" SET rolle = $2 WHERE id = $1', [neu.id, rollen[wer]]);
    }
  }, 90_000);

  beforeEach(async () => {
    gesendet.length = 0;
    await ereignisseAbraeumen(pool);
    await chatLeeren(pool);
    await pool.query('DELETE FROM cockpit.einladung');
    await pool.query('DELETE FROM cockpit.zugang_wiederherstellung');
    await pool.query(`DELETE FROM cockpit."user" WHERE id LIKE 'ziel-%'`);
    await konto('ziel-admin', 'betriebs_admin');
    await pool.query(`UPDATE cockpit.session SET "createdAt" = now()`);
  });

  afterAll(async () => {
    await Promise.all([app.close(), appBetreiber.close(), appOhneMail.close()]);
    await chatLeeren(pool);
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    await pool.end();
  });

  describe('im Speicher', () => {
    it('markiert das Konto, beendet Sitzungen, meldet Push ab, lässt seine Einladungen verfallen und protokolliert', async () => {
      await pool.query(`INSERT INTO cockpit.session (id, "expiresAt", token, "updatedAt", "userId") VALUES ('s-ziel', now() + interval '1 day', 't-ziel', now(), 'ziel-admin')`);
      await pool.query(`INSERT INTO cockpit.push_abo (benutzer_id, endpoint, schluessel_p256dh, schluessel_auth) VALUES ('ziel-admin', 'https://push.example.com/a', 'p', 'a'), ($1, 'https://push.example.com/b', 'p', 'a')`, [ids.admin]);
      const erste = await einladung('eins@example.org', 'ziel-admin');
      const zweite = await einladung('zwei@example.org', 'ziel-admin', 'betriebs_admin');
      await einladung('fremd@example.org', ids.admin);
      const marke = await protokollMarke(pool);

      expect(await entfernen('ziel-admin', ids.admin)).toEqual({ ok: true, wert: undefined });

      expect(await geloescht('ziel-admin')).toBe(true);
      expect((await pool.query(`SELECT 1 FROM cockpit.session WHERE "userId" = 'ziel-admin'`)).rowCount).toBe(0);
      const abos = await pool.query(`SELECT benutzer_id, abgemeldet_am IS NOT NULL AS ab FROM cockpit.push_abo ORDER BY endpoint`);
      expect(abos.rows).toEqual([{ benutzer_id: 'ziel-admin', ab: true }, { benutzer_id: ids.admin, ab: false }]);
      expect(await offeneEinladungen()).toEqual(['fremd@example.org']);
      const zurueckgezogen = (id: number, rolle: string) => ({ art: 'einladung_zurueckgezogen', akteur: ids.admin, ziel: null, einzelheiten: { einladung_id: id, rolle } });
      const eintraege = await protokollSeit(pool, marke);
      expect(eintraege[0]).toEqual({ art: 'konto_entfernt', akteur: ids.admin, ziel: 'ziel-admin', einzelheiten: { rolle: 'betriebs_admin' } });
      expect(eintraege.slice(1)).toEqual(expect.arrayContaining([zurueckgezogen(erste, 'betrieb_mitarbeiter'), zurueckgezogen(zweite, 'betriebs_admin')]));
      expect(eintraege).toHaveLength(3);
    });

    it('lässt beim Entfernen eines Mitarbeiters dessen offene Einladungen ebenfalls verfallen (K3)', async () => {
      await konto('ziel-mitarbeiter', 'betrieb_mitarbeiter');
      await einladung('eins@example.org', 'ziel-mitarbeiter');

      expect(await kontoEntfernen(pool, 'ziel-mitarbeiter', { id: ids.admin, erlaubt: () => true })).toEqual({ ok: true, wert: undefined });

      expect(await offeneEinladungen()).toEqual([]);
    });

    it.each([
      ['eines Betriebs-Admins', 'betriebs_admin', (id: string) => entfernen(id, ids.admin)],
      ['eines Mitarbeiters', 'betrieb_mitarbeiter', (id: string) => kontoEntfernen(pool, id, { id: ids.admin, erlaubt: () => true })],
    ] as const)('lässt beim Entfernen %s die Links und Adressänderungen verfallen, die es für andere angestoßen hat', async (_name, rolle, weg) => {
      await pool.query(`DELETE FROM cockpit."user" WHERE id = 'ziel-admin'`);
      for (const [id, als] of [['ziel-geht', rolle], ['ziel-eins', 'betrieb_mitarbeiter'], ['ziel-zwei', 'betrieb_mitarbeiter']] as const) {
        await konto(id, als);
      }
      const alles = (id: string): Handelnder => ({ id, erlaubt: () => true });
      const von = await faktorZuruecksetzen(pool, 'ziel-eins', alles('ziel-geht'), new Date());
      const andere = await faktorZuruecksetzen(pool, 'ziel-zwei', alles(ids.admin), new Date());
      await pool.query(
        `INSERT INTO cockpit.email_aenderung (benutzer_id, neue_email, token_hash, beantragt_von, ablauf_am)
         VALUES ('ziel-eins', 'fremd@example.org', repeat('ab', 32), 'ziel-geht', now() + interval '1 hour'),
                ('ziel-zwei', 'bleibt@example.org', repeat('cd', 32), $1, now() + interval '1 hour')`,
        [ids.admin],
      );
      const marke = await protokollMarke(pool);

      expect(await weg('ziel-geht')).toEqual({ ok: true, wert: undefined });

      const gueltig = async (ergebnis: typeof von): Promise<boolean> => ergebnis.ok && (await wiederherstellungPruefen(pool, ergebnis.wert.token)).gueltig;
      expect([await gueltig(von), await gueltig(andere)]).toEqual([false, true]);
      const offen = await pool.query('SELECT neue_email FROM cockpit.email_aenderung WHERE verbraucht_am IS NULL');
      expect(offen.rows).toEqual([{ neue_email: 'bleibt@example.org' }]);
      // Das andere Konto bleibt gesperrt, und protokolliert werden nur Einladungen.
      expect((await pool.query(`SELECT password FROM cockpit.account WHERE "userId" = 'ziel-eins'`)).rows).not.toEqual([{ password: 'altes-passwort' }]);
      expect((await protokollSeit(pool, marke)).map((eintrag) => eintrag.art)).toEqual(['konto_entfernt']);
    });

    it('merkt sich beim Zurücksetzen, wer den Link ausgestellt hat; am Server niemanden', async () => {
      await konto('ziel-eins', 'betrieb_mitarbeiter');
      await konto('ziel-zwei', 'betrieb_mitarbeiter');

      await faktorZuruecksetzen(pool, 'ziel-eins', { id: ids.admin, erlaubt: () => true }, new Date());
      await kontoEntsperren(pool, 'ziel-zwei');

      const links = await pool.query('SELECT benutzer_id, ausgestellt_von FROM cockpit.zugang_wiederherstellung ORDER BY benutzer_id');
      expect(links.rows).toEqual([
        { benutzer_id: 'ziel-eins', ausgestellt_von: ids.admin },
        { benutzer_id: 'ziel-zwei', ausgestellt_von: null },
      ]);
    });

    it('lässt die Einladung eines entfernten Absenders beim Einlösen nie gelten, die vom Server schon', async () => {
      const vonAdmin = await einladung('eins@example.org', 'ziel-admin');
      const vomServer = await einladung('zwei@example.org', ids.admin);
      await pool.query('UPDATE cockpit.einladung SET eingeladen_von = NULL WHERE id = $1', [vomServer]);
      const hinfaellig = (id: number) => einladungHinfaellig(pool, String(id), false, new Date());
      expect(await hinfaellig(vonAdmin)).toBeUndefined();

      expect((await entfernen('ziel-admin', ids.admin)).ok).toBe(true);
      // Als wäre sie im selben Moment verschickt worden: wieder offen.
      await pool.query('UPDATE cockpit.einladung SET verbraucht_am = NULL WHERE id = $1', [vonAdmin]);

      expect([await hinfaellig(vonAdmin), await hinfaellig(vomServer)]).toEqual(['absender', undefined]);
    });

    it('erkennt Link und Adressantrag eines entfernten Ausstellers nicht an, auch wenn sie im selben Moment entstanden', async () => {
      await konto('ziel-eins', 'betrieb_mitarbeiter');
      const link = await faktorZuruecksetzen(pool, 'ziel-eins', { id: 'ziel-admin', erlaubt: () => true }, new Date());
      await pool.query(
        `INSERT INTO cockpit.email_aenderung (benutzer_id, neue_email, token_hash, beantragt_von, ablauf_am)
         VALUES ('ziel-eins', 'fremd@example.org', $1, 'ziel-admin', now() + interval '1 hour')`,
        [tokenHashen('adress-link')],
      );
      const token = link.ok ? link.wert.token : '';
      const vorher = await wiederherstellungPruefen(pool, token);
      const antrag = await emailLinkPruefen(pool, 'adress-link', new Date());
      expect([vorher.gueltig, antrag.gueltig]).toEqual([true, true]);
      expect((await entfernen('ziel-admin', ids.admin)).ok).toBe(true);
      // Als wären beide im selben Moment entstanden: wieder offen.
      await pool.query('UPDATE cockpit.zugang_wiederherstellung SET verbraucht_am = NULL');
      await pool.query('UPDATE cockpit.email_aenderung SET verbraucht_am = NULL');

      expect(await wiederherstellungPruefen(pool, token)).toEqual({ gueltig: false });
      expect(await wiederherstellungEinloesen(pool, vorher.id ?? '', 'neuer-hash')).toBeUndefined();
      expect(await emailLinkPruefen(pool, 'adress-link', new Date())).toEqual({ gueltig: false });
      expect(await emailLinkEinloesen(pool, antrag.id ?? '', new Date())).toEqual({ art: 'ungueltig' });

      const stand = await pool.query(`SELECT u.email, a.password = 'neuer-hash' AS gesetzt FROM cockpit."user" u JOIN cockpit.account a ON a."userId" = u.id WHERE u.id = 'ziel-eins'`);
      expect(stand.rows).toEqual([{ email: 'ziel-eins@example.org', gesetzt: false }]);
    });

    it('entfernt einen Betriebs-Admin nie über `kontoEntfernen`, und `adminEntfernen` niemanden sonst', async () => {
      await konto('ziel-mitarbeiter', 'betrieb_mitarbeiter');
      const alles = { id: ids.admin, erlaubt: () => true };

      expect(await kontoEntfernen(pool, 'ziel-admin', alles)).toEqual({ ok: false, grund: 'verboten' });
      expect(await adminEntfernen(pool, 'ziel-mitarbeiter', alles, { ausnahme: false })).toEqual({ ok: false, grund: 'verboten' });
      expect(await entfernen('gibt-es-nicht', ids.admin)).toEqual({ ok: false, grund: 'unbekannt' });
      expect([await geloescht('ziel-admin'), await geloescht('ziel-mitarbeiter')]).toEqual([false, false]);
    });

    /** Eine offene Transaktion, die wie `kontoEntsperren` die Zeile des Kontos `id` sperrt. */
    async function mitGesperrtemKonto(id: string, danach: (sperre: pg.PoolClient) => Promise<void>): Promise<void> {
      const sperre = await pool.connect();
      try {
        await sperre.query('BEGIN');
        await sperre.query('SELECT 1 FROM cockpit."user" WHERE id = $1 FOR UPDATE', [id]);
        await danach(sperre);
      } finally {
        await sperre.query('ROLLBACK');
        sperre.release();
      }
    }

    it('wartet auf das laufende Zurücksetzen des verbleibenden Betriebs-Admins und lehnt dann ab', async () => {
      await konto('ziel-rest', 'betriebs_admin');

      await nurMitFaktor(['ziel-admin', 'ziel-rest'], async () => {
        await mitGesperrtemKonto('ziel-rest', async (sperre) => {
          await sperre.query('SELECT cockpit.zweite_faktoren_entfernen($1)', ['ziel-rest']);
          const ergebnis = entfernen('ziel-admin', ids.betreuer);
          await bisWartend(pool, 1);
          await sperre.query('COMMIT');

          expect(await ergebnis).toEqual({ ok: false, grund: 'letzter' });
          expect(await geloescht('ziel-admin')).toBe(false);
        });
      });
    });

    // Setzt das Ziel im selben Moment einen anderen zurück, braucht dessen Link eine Schlüsselsperre auf das Ziel.
    it('sperrt die übrigen Betriebs-Admins vor dem Ziel: kein Deadlock mit dem Zurücksetzen durch das Ziel', async () => {
      await konto('ziel-rest', 'betriebs_admin');

      await mitGesperrtemKonto('ziel-rest', async (sperre) => {
        const ergebnis = entfernen('ziel-admin', ids.betreuer);
        await bisWartend(pool, 1);
        await sperre.query(
          `INSERT INTO cockpit.zugang_wiederherstellung (benutzer_id, token_hash, ablauf_am, ausgestellt_von) VALUES ('ziel-rest', repeat('ef', 32), now() + interval '1 hour', 'ziel-admin')`,
        );
        await sperre.query('COMMIT');

        expect(await ergebnis).toEqual({ ok: true, wert: undefined });
      });
    });

    it('lehnt den letzten mit Zugang ab, auch wenn daneben ein gesperrter besteht; der gesperrte lässt sich entfernen', async () => {
      await konto('ziel-gesperrt', 'betriebs_admin', false);
      await einladung('eins@example.org', 'ziel-admin');

      await nurMitFaktor(['ziel-admin'], async () => {
        const marke = await protokollMarke(pool);
        expect(await entfernen('ziel-admin', ids.betreuer)).toEqual({ ok: false, grund: 'letzter' });
        expect(await geloescht('ziel-admin')).toBe(false);
        expect(await offeneEinladungen()).toEqual(['eins@example.org']);
        expect(await protokollSeit(pool, marke)).toEqual([]);

        expect(await entfernen('ziel-gesperrt', ids.betreuer)).toEqual({ ok: true, wert: undefined });
      });
    });

    it('lässt den Hauptbetreuer mit Ausnahme auch den letzten entfernen, sonst niemanden mit Ausnahme', async () => {
      await nurMitFaktor(['ziel-admin'], async () => {
        await konto('ziel-gesperrt', 'betriebs_admin', false);
        expect(await entfernen('ziel-gesperrt', 'ziel-admin', true)).toEqual({ ok: false, grund: 'verboten' });
        expect(await entfernen('ziel-admin', ids.betreuer, true)).toEqual({ ok: true, wert: undefined });
      });
    });

    it('lässt von zwei Betriebs-Admins, die sich gleichzeitig entfernen, genau einen übrig', async () => {
      await konto('ziel-zwei', 'betriebs_admin');

      await nurMitFaktor(['ziel-admin', 'ziel-zwei'], async () => {
        const ergebnisse = await Promise.all([entfernen('ziel-zwei', 'ziel-admin'), entfernen('ziel-admin', 'ziel-zwei')]);

        expect(ergebnisse.map((ergebnis) => ergebnis.ok).sort()).toEqual([false, true]);
        expect(ergebnisse.find((ergebnis) => !ergebnis.ok)).toEqual({ ok: false, grund: 'verboten' });
        expect([await geloescht('ziel-admin'), await geloescht('ziel-zwei')].sort()).toEqual([false, true]);
      });
    });

    it.each([
      ['eben entfernt', `UPDATE cockpit."user" SET geloescht_am = now(), geloescht_von = 'test', geloescht_email = email, email = 'geloescht-' || id || '@geloescht.invalid' WHERE id = 'ziel-handelnd'`],
      ['ohne zweiten Faktor', `UPDATE cockpit."user" SET "twoFactorEnabled" = false WHERE id = 'ziel-handelnd'`],
      ['zum Mitarbeiter geworden', `UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = 'ziel-handelnd'`],
    ])('lehnt ab, wenn der Handelnde %s ist, auch wenn genug andere übrig sind', async (_name, sql) => {
      await konto('ziel-handelnd', 'betriebs_admin');
      await pool.query(sql);

      expect(await entfernen('ziel-admin', 'ziel-handelnd')).toEqual({ ok: false, grund: 'verboten' });
      expect(await geloescht('ziel-admin')).toBe(false);
    });

    it('wartet auf eine laufende Sperre der Betreuer-Person und lehnt sie dann ab', async () => {
      await alsWeitereBetreuung(async (id) => {
        const sperre = await pool.connect();
        try {
          await sperre.query('BEGIN');
          await sperre.query('UPDATE cockpit.betreuer_person SET gesperrt_am = now(), gesperrt_von = $2 WHERE benutzer_id = $1', [id, ids.betreuer]);
          const ergebnis = entfernen('ziel-admin', id);
          await bisWartend(pool, 1);
          await sperre.query('COMMIT');

          expect(await ergebnis).toEqual({ ok: false, grund: 'verboten' });
          expect(await geloescht('ziel-admin')).toBe(false);
        } finally {
          sperre.release();
        }
      });
    });

    // `betreuerUebergeben` sperrt erst das Konto, dann die Betreuer-Person; andersherum hielte jeder, was der andere braucht.
    it('sperrt erst das Konto des Handelnden, dann seine Betreuer-Person, wie die Übergabe (kein Deadlock)', async () => {
      await alsWeitereBetreuung(async (id) => {
        const uebergabe = await pool.connect();
        try {
          await uebergabe.query('BEGIN');
          await uebergabe.query('SELECT 1 FROM cockpit."user" WHERE id = $1 FOR UPDATE', [id]);
          const ergebnis = entfernen('ziel-admin', id);
          await bisWartend(pool, 1);
          await uebergabe.query('UPDATE cockpit.betreuer_person SET eingeladen_von = eingeladen_von WHERE benutzer_id = $1', [id]);
          await uebergabe.query('COMMIT');

          expect(await ergebnis).toEqual({ ok: true, wert: undefined });
        } finally {
          await uebergabe.query('ROLLBACK');
          uebergabe.release();
        }
      });
    });

    it('lehnt eine gesperrte Betreuer-Person ab', async () => {
      await konto('ziel-betreuung', 'betrieb_mitarbeiter');
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betreuer', betreuer_art = 'weitere' WHERE id = 'ziel-betreuung'`);
      await pool.query(`INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von, gesperrt_am, gesperrt_von) VALUES ('ziel-betreuung', $1, now(), $1)`, [ids.betreuer]);

      try {
        expect(await entfernen('ziel-admin', 'ziel-betreuung')).toEqual({ ok: false, grund: 'verboten' });
      } finally {
        await pool.query(`DELETE FROM cockpit.betreuer_person WHERE benutzer_id = 'ziel-betreuung'`);
        await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = 'ziel-betreuung'`);
      }
    });
  });

  const seite = (wer: Wer, url: string, instanz = app) => instanz.inject({ method: 'GET', url, headers: { cookie: cookies[wer] } });

  async function senden(wer: Wer, url: string, felder: Record<string, string> = {}, instanz = app, kopf: Record<string, string> = HERKUNFT) {
    const antwort = await instanz.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, cookie: cookies[wer], ...kopf }, payload: formular(felder) });
    await zustellungenAbwarten();
    return antwort;
  }

  const feld = (html: string, name: string): string => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1] ?? '';
  const bestaetigung = (html: string) => ({ aktion: feld(html, 'aktion'), wert: feld(html, 'wert'), bis: feld(html, 'bis'), token: feld(html, 'token') });
  const formulare = (html: string): string[] => [...html.matchAll(/name="aktion" value="([a-z]+)"/g)].map((treffer) => treffer[1] ?? '');
  const entferntMails = () => gesendet.filter((mail) => mail.betreff === BETREFF);

  /** Die zwei Schritte je Seite: die Adresse des ersten POST samt Feldern und die der Bestätigung. */
  const WEGE = [
    { name: 'Benutzer', wer: 'admin', erster: '/benutzer/ziel-admin/aendern', felder: { aktion: 'entfernen' } as Record<string, string>, bestaetigen: '/benutzer/ziel-admin/bestaetigen', danach: '/benutzer?entfernt=1' },
    { name: 'Betriebs-Admins', wer: 'betreuer', erster: `${SEITE}/ziel-admin/entfernen`, felder: {}, bestaetigen: `${SEITE}/ziel-admin/bestaetigen`, danach: `${SEITE}?entfernt=1` },
  ] as const;

  describe.each(WEGE)('über die Seite $name', ({ wer, erster, felder, bestaetigen, danach }) => {
    it('entfernt nach der Bestätigung und meldet es den übrigen Betriebs-Admins, ohne Link und Adresse', async () => {
      const frage = await senden(wer, erster, felder);
      expect(frage.statusCode).toBe(200);
      expect(frage.body).toContain('Das Konto wird entfernt.');
      expect(await geloescht('ziel-admin')).toBe(false);

      const fertig = await senden(wer, bestaetigen, bestaetigung(frage.body));

      expect(fertig.statusCode).toBe(303);
      expect(fertig.headers.location).toBe(danach);
      expect(await geloescht('ziel-admin')).toBe(true);
      expect((await seite(wer, danach)).body).toContain('Das Konto ist entfernt.');
      expect(entferntMails().map((mail) => mail.an)).toEqual(['admin@example.org']);
      expect(gesendet.map((mail) => mail.an)).not.toContain('ziel-admin@example.org');
      const [mail] = entferntMails();
      expect(mail?.text).toContain('„ziel-admin“');
      expect(`${mail?.text ?? ''}${mail?.html ?? ''}`).not.toMatch(/http|@example/);
    });

    it('verlangt mit einer alten Anmeldung den Faktor in der Aktion und führt dann aus', async () => {
      await sitzungAltern(pool, cookies[wer], 16);
      const zuerst = await senden(wer, erster, felder);
      expect(zuerst.statusCode).toBe(403);
      expect(zuerst.body).toContain(SEITE_BESTAETIGEN);
      expect(await geloescht('ziel-admin')).toBe(false);

      const frage = await senden(wer, erster, { __bestaetigung: siegelAus(zuerst.body), code: await totpCode(auth, geheimnisse[wer]) });
      expect(frage.statusCode).toBe(200);
      // Wie im Browser: die Bestätigung reist als Cookie mit.
      const cookie = `${cookies[wer]}; ${cookieKopf(frage.headers['set-cookie'])}`;
      const fertig = await senden(wer, bestaetigen, bestaetigung(frage.body), app, { ...HERKUNFT, cookie });

      expect(fertig.statusCode).toBe(303);
      expect(await geloescht('ziel-admin')).toBe(true);
    });

    it('weist eine fremde Herkunft und eine veränderte Bestätigung ab', async () => {
      const frage = await senden(wer, erster, felder);
      const fremd = await senden(wer, bestaetigen, bestaetigung(frage.body), app, { host: 'localhost:3000', origin: 'https://nachbar.example.com' });
      const falsch = await senden(wer, bestaetigen, { ...bestaetigung(frage.body), token: 'A'.repeat(43) });

      expect([fremd.statusCode, falsch.statusCode]).toEqual([403, 403]);
      expect(await geloescht('ziel-admin')).toBe(false);
    });
  });

  describe('die Seite Betriebs-Admins', () => {
    it('lässt eine weitere Betreuer-Person auf der Betreiber-Instanz den letzten Betriebs-Admin nicht entfernen', async () => {
      await alsWeitereBetreuung(async () => {
        await nurMitFaktor(['ziel-admin'], async () => {
          const frage = await senden('mitarbeiter', `${SEITE}/ziel-admin/entfernen`, {}, appBetreiber);
          const antwort = await senden('mitarbeiter', `${SEITE}/ziel-admin/bestaetigen`, bestaetigung(frage.body), appBetreiber);

          expect([frage.statusCode, antwort.statusCode]).toEqual([200, 409]);
          expect(antwort.body).toContain(LETZTER);
          expect(await geloescht('ziel-admin')).toBe(false);
        });
      });
    });

    it.each([
      ['zuruecksetzen', 'entfernen'],
      ['entfernen', 'zuruecksetzen'],
    ])('weist eine für „%s“ ausgestellte Bestätigung mit aktion=%s ab', async (ausgestellt, aktion) => {
      const frage = await senden('betreuer', `${SEITE}/ziel-admin/${ausgestellt}`);
      expect(frage.statusCode).toBe(200);
      const antwort = await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, { ...bestaetigung(frage.body), aktion });

      expect(antwort.statusCode).toBe(403);
      expect(await geloescht('ziel-admin')).toBe(false);
      expect((await pool.query('SELECT 1 FROM cockpit.zugang_wiederherstellung')).rowCount).toBe(0);
    });
  });

  describe('die Seite eines Betriebs-Admins unter Benutzer', () => {
    it('zeigt nur „Konto entfernen“, keine eigenen Rollen und keine beantragte Adresse', async () => {
      await pool.query(`INSERT INTO cockpit.email_aenderung (benutzer_id, neue_email, token_hash, beantragt_von, ablauf_am) VALUES ('ziel-admin', 'geheim-neu@example.org', repeat('cd', 32), $1, now() + interval '1 hour')`, [ids.admin]);
      await eigeneRolleAnlegen(pool, { name: 'Kassenprüfung', rechte: [], module: [], von: ids.admin });

      try {
        const antwort = await seite('admin', '/benutzer/ziel-admin');

        expect(antwort.statusCode).toBe(200);
        expect(formulare(antwort.body)).toEqual(['entfernen']);
        expect([...antwort.body.matchAll(/<form [^>]*action="(\/benutzer[^"]*)"/g)].map((treffer) => treffer[1])).toEqual(['/benutzer/ziel-admin/aendern']);
        expect(antwort.body).not.toContain('geheim-neu@example.org');
        expect(antwort.body).not.toContain('Eigene Rollen');
        expect((await seite('admin', '/benutzer')).body).toContain('href="/benutzer/ziel-admin"');
      } finally {
        await pool.query('DELETE FROM cockpit.eigene_rolle_stand');
        await pool.query('DELETE FROM cockpit.eigene_rolle');
        await pool.query(`DELETE FROM cockpit.email_aenderung WHERE benutzer_id = 'ziel-admin'`);
      }
    });

    it('nimmt ein vor dem Entfernen geladenes Formular des Entfernten nicht mehr an', async () => {
      const entfernter = await kontoEinrichten(appOhneMail, auth, { email: 'ziel-geht@example.org', passwort: PASSWORT, name: 'ziel-geht', mitZweitemFaktor: true });
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betriebs_admin' WHERE id = $1`, [entfernter.id]);
      const als = { ...HERKUNFT, cookie: entfernter.cookie };
      try {
        const frage = await senden('admin', '/benutzer/ziel-admin/aendern', { aktion: 'entfernen' }, app, als);
        expect(frage.statusCode).toBe(200);
        expect((await entfernen(entfernter.id, ids.admin)).ok).toBe(true);

        const antwort = await senden('admin', '/benutzer/ziel-admin/bestaetigen', bestaetigung(frage.body), app, als);

        expect([antwort.statusCode, antwort.headers.location]).toEqual([303, '/anmelden']);
        expect(await geloescht('ziel-admin')).toBe(false);
      } finally {
        await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = $1`, [entfernter.id]);
      }
    });

    it.each(['name', 'email', 'rolle', 'zuruecksetzen'])('weist die Aktion %s ab', async (aktion) => {
      const erster = await senden('admin', '/benutzer/ziel-admin/aendern', { aktion, wert: 'betrieb_mitarbeiter' });
      const zweiter = await senden('admin', '/benutzer/ziel-admin/bestaetigen', { aktion, wert: 'betrieb_mitarbeiter', bis: '1', token: 'A'.repeat(43) });

      expect([erster.statusCode, zweiter.statusCode]).toEqual([403, 403]);
      expect(await geloescht('ziel-admin')).toBe(false);
    });

    it.each(['vergeben', 'entziehen'])('hält eigene Rollen %s an einem Betriebs-Admin verschlossen', async (weg) => {
      expect((await senden('admin', `/benutzer/ziel-admin/rollen/${weg}`, { rolle: '1' })).statusCode).toBe(404);
    });
  });

  describe('die Seite Betriebs-Admins', () => {
    it('bietet das Entfernen auch ohne Mailversand an und führt es aus', async () => {
      expect((await seite('betreuer', SEITE, appOhneMail)).body).toContain(`action="${SEITE}/ziel-admin/entfernen"`);

      const frage = await senden('betreuer', `${SEITE}/ziel-admin/entfernen`, {}, appOhneMail);
      const fertig = await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, bestaetigung(frage.body), appOhneMail);

      expect(fertig.statusCode).toBe(303);
      expect(await geloescht('ziel-admin')).toBe(true);
    });

    it('lehnt den letzten mit Zugang mit dem Hinweis ab; auf der Betreiber-Instanz geht es', async () => {
      await nurMitFaktor(['ziel-admin'], async () => {
        const frage = await senden('betreuer', `${SEITE}/ziel-admin/entfernen`);
        const abgelehnt = await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, bestaetigung(frage.body));

        expect(abgelehnt.statusCode).toBe(409);
        expect(abgelehnt.body).toContain(LETZTER);
        expect(await geloescht('ziel-admin')).toBe(false);
        expect(gesendet).toEqual([]);

        const nochmal = await senden('betreuer', `${SEITE}/ziel-admin/entfernen`, {}, appBetreiber);
        const fertig = await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, bestaetigung(nochmal.body), appBetreiber);
        expect(fertig.statusCode).toBe(303);
        expect(await geloescht('ziel-admin')).toBe(true);
      });
    });

    it('lässt den Hauptbetreuer auf der Betreiber-Instanz den letzten auch unter Benutzer entfernen', async () => {
      await nurMitFaktor(['ziel-admin'], async () => {
        const frage = await senden('betreuer', '/benutzer/ziel-admin/aendern', { aktion: 'entfernen' }, appBetreiber);
        const fertig = await senden('betreuer', '/benutzer/ziel-admin/bestaetigen', bestaetigung(frage.body), appBetreiber);

        expect(fertig.statusCode).toBe(303);
        expect(await geloescht('ziel-admin')).toBe(true);
      });
    });

    it.each(['admin', 'mitarbeiter'] as const)('antwortet %s mit der neutralen 404', async (wer) => {
      expect((await senden(wer, `${SEITE}/ziel-admin/entfernen`)).statusCode).toBe(404);
      expect(await geloescht('ziel-admin')).toBe(false);
    });
  });
});
