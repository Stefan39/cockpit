/**
 * Ein offener Chat-Stream endet mit dem Zugang (COPI-279), mit echten Sitzungen gegen die echte Datenbank.
 *
 * Sicherheitskritisch: Wer entfernt, abgemeldet oder ohne Chat-Recht ist, liest nicht weiter mit. Geprüft wird vor jeder
 * Nachricht (Server mit seltenem Puls) und bei jedem Puls (Server mit kurzem Puls), ohne die Sitzung dabei zu verlängern.
 * Läuft nur mit `TEST_DATABASE_URL` und räumt dort Chat und Konten ab.
 */
import type { FastifyInstance } from 'fastify';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { kontoEntfernen } from '../src/auth/benutzer-bearbeiten-speicher.js';
import { faktorEntfernen } from '../src/auth/faktoren.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { ChatEreignisse } from '../src/chat/ereignisse.js';
import { nachrichtAnlegen, teamKanal } from '../src/chat/nachricht-speicher.js';
import { buildApp } from '../src/server/app.js';
import { chatLeeren, FORMULAR_KOPF, kontenLoeschen, kontoEinrichten, type Konto } from './hilfen.js';
import { stromOeffnen, type Strom } from './strom-hilfe.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const PFAD = '/chat/team/ereignisse';

interface Server {
  readonly app: FastifyInstance;
  readonly ereignisse: ChatEreignisse;
  basis: string;
}

describe.skipIf(!testDatenbankUrl)('Chat-Stream endet mit dem Zugang (echte Sitzungen)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let ruhig: Server;
  let pulsend: Server;
  let konto: Konto;
  const offen: Strom[] = [];

  async function serverStarten(chatPulsMs: number): Promise<Server> {
    const ereignisse = new ChatEreignisse();
    const app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, chatEreignisse: ereignisse, chatPulsMs });
    await app.listen({ port: 0, host: '127.0.0.1' });
    return { app, ereignisse, basis: `http://127.0.0.1:${String((app.server.address() as AddressInfo).port)}` };
  }

  async function oeffnen(server: Server): Promise<Strom> {
    const strom = await stromOeffnen(`${server.basis}${PFAD}`, offen, { cookie: konto.cookie });
    await bis(() => server.ereignisse.anzahl === 1);
    return strom;
  }

  async function bis(bedingung: () => boolean): Promise<void> {
    for (let versuch = 0; versuch < 100 && !bedingung(); versuch++) {
      await new Promise((weiter) => setTimeout(weiter, 20));
    }
    expect(bedingung()).toBe(true);
  }

  async function melden(server: Server, inhalt: string): Promise<void> {
    const kanalId = (await teamKanal(pool)).id;
    server.ereignisse.melden(await nachrichtAnlegen(pool, { kanalId, absenderArt: 'mensch', absenderId: konto.id, inhalt }));
  }

  const sitzungen = async (): Promise<string[]> =>
    (await pool.query<{ id: string }>('SELECT id FROM cockpit.session WHERE "userId" = $1', [konto.id])).rows.map((zeile) => zeile.id);

  /** Ein zweiter Faktor mehr und ein zweites Gerät; dort wird dann ein Faktor entfernt. */
  async function faktorAufAnderemGeraetEntfernen(eigeneSitzung?: string): Promise<void> {
    await pool.query(
      `INSERT INTO cockpit.passkey (id, benutzer_id, oeffentlicher_schluessel, zaehler, transports, name) VALUES ('pk-strom', $1, '\\x00', 0, '{}', 'iMac')`,
      [konto.id],
    );
    await pool.query(
      `INSERT INTO cockpit.session (id, "expiresAt", token, "updatedAt", "userId") VALUES ('geraet-b', now() + interval '1 day', 'token-geraet-b', now(), $1)`,
      [konto.id],
    );
    expect((await faktorEntfernen(pool, konto.id, { art: 'passkey', id: 'pk-strom' }, eigeneSitzung ?? 'geraet-b')).ok).toBe(true);
  }

  /** Womit der Zugang endet: erst vorbereiten (vor dem Öffnen), dann wegnehmen (bei offenem Stream). */
  const ENDE: readonly (readonly [string, () => Promise<unknown>, () => Promise<unknown>])[] = [
    ['dem Entfernen des Kontos', () => Promise.resolve(), () => kontoEntfernen(pool, konto.id, { id: 'test', erlaubt: () => true })],
    ['dem Entfernen eines Faktors auf einem anderen Gerät', () => Promise.resolve(), () => faktorAufAnderemGeraetEntfernen()],
    ['dem Abmelden', () => Promise.resolve(), () => ruhig.app.inject({ method: 'POST', url: '/abmelden', headers: { ...FORMULAR_KOPF, cookie: konto.cookie, host: 'localhost:3000', origin: BASIS_URL } })],
    [
      // Die Sitzung bleibt, nur das Recht geht.
      'dem Entzug des Chat-Rechts',
      async () => {
        await pool.query(`UPDATE cockpit."user" SET rolle = 'betreuer', betreuer_art = 'weitere' WHERE id = $1`, [konto.id]);
        await pool.query('INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von) VALUES ($1, $1)', [konto.id]);
      },
      () => pool.query('UPDATE cockpit.betreuer_person SET gesperrt_am = now(), gesperrt_von = $1 WHERE benutzer_id = $1', [konto.id]),
    ],
  ];

  const aufraeumen = async (): Promise<void> => {
    await chatLeeren(pool);
    await pool.query('DELETE FROM cockpit.betreuer_person');
    await kontenLoeschen(pool);
  };

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    ruhig = await serverStarten(60_000);
    pulsend = await serverStarten(50);
  });

  beforeEach(async () => {
    await aufraeumen();
    konto = await kontoEinrichten(ruhig.app, auth, { email: 'anna@example.org', passwort: PASSWORT, name: 'Anna Berg', mitZweitemFaktor: true });
  });

  afterEach(async () => {
    for (const strom of offen.splice(0)) {
      strom.schliessen();
    }
    await bis(() => ruhig.ereignisse.anzahl === 0 && pulsend.ereignisse.anzahl === 0);
  });

  afterAll(async () => {
    await Promise.all([ruhig.app.close(), pulsend.app.close()]);
    await aufraeumen();
    await pool.end();
  });

  it.each(ENDE)('schickt nach %s keine neue Nachricht mehr und beendet die Verbindung', async (_name, vorbereiten, wegnehmen) => {
    await vorbereiten();
    const strom = await oeffnen(ruhig);
    await melden(ruhig, 'noch dabei');
    await strom.warten((text) => text.includes('noch dabei'));

    await wegnehmen();
    await melden(ruhig, 'nicht mehr dabei');

    await strom.ende();
    expect(strom.text()).not.toContain('nicht mehr dabei');
    await bis(() => ruhig.ereignisse.anzahl === 0);
  });

  it.each(ENDE)('endet nach %s auch ohne Nachricht beim nächsten Puls, und neu verbinden gibt keinen Stream', async (_name, vorbereiten, wegnehmen) => {
    await vorbereiten();
    const strom = await oeffnen(pulsend);
    await strom.warten((text) => text.includes(': puls'));

    await wegnehmen();

    await strom.ende();
    // Kein `text/event-stream` mehr: damit gibt der Browser (`EventSource`) auf, statt es immer wieder zu versuchen.
    const erneut = await stromOeffnen(`${pulsend.basis}${PFAD}`, offen, { cookie: konto.cookie });
    expect([erneut.status === 200, String(erneut.kopf['content-type']).startsWith('text/event-stream')]).not.toEqual([true, true]);
    expect(pulsend.ereignisse.anzahl).toBe(0);
  });

  it('läuft mit der eigenen, gültigen Sitzung weiter, auch wenn andere Geräte abgemeldet werden', async () => {
    const [eigene] = await sitzungen();
    const strom = await oeffnen(pulsend);

    await faktorAufAnderemGeraetEntfernen(eigene);
    const vorher = strom.text().length;
    await strom.warten((text) => text.slice(vorher).split(': puls').length > 3);
    await melden(pulsend, 'immer noch dabei');

    await strom.warten((text) => text.includes('immer noch dabei'));
  });

  it('verlängert die Sitzung beim Prüfen nicht: ein offener Tab hält sie nicht am Leben', async () => {
    const strom = await oeffnen(pulsend);
    // Fällig zum Verlängern: Better Auth täte es beim nächsten gewöhnlichen Lesen (`updateAge`, ein Tag).
    const bisDahin = `SELECT "expiresAt" AS bis FROM cockpit.session WHERE "userId" = $1`;
    await pool.query(`UPDATE cockpit.session SET "expiresAt" = now() + interval '2 days' WHERE "userId" = $1`, [konto.id]);
    const vorher = (await pool.query<{ bis: Date }>(bisDahin, [konto.id])).rows;

    await melden(pulsend, 'eine');
    await strom.warten((text) => text.includes('eine'));
    const laenge = strom.text().length;
    await strom.warten((text) => text.slice(laenge).split(': puls').length > 3);

    expect((await pool.query<{ bis: Date }>(bisDahin, [konto.id])).rows).toEqual(vorher);
  });

  it('endet, wenn die Sitzung abläuft', async () => {
    const strom = await oeffnen(pulsend);
    await pool.query(`UPDATE cockpit.session SET "expiresAt" = now() - interval '1 minute' WHERE "userId" = $1`, [konto.id]);

    await strom.ende();
  });
});
