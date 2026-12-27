/**
 * Modulrechte wirksam (COPI-260) gegen eine echte PostgreSQL, mit dem Beispiel-Modul Auswahl als Manifest, dessen Entscheidung
 * das Recht `auswahl_entscheiden` verlangt: wer ohne Recht das Formular abschickt, bekommt 403 und nichts wird gespeichert;
 * die Aufgabe steht nur bei Konten mit dem Recht unter „Freigaben“; ein Block ohne Manifest darf kein Recht nennen.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse as yamlParsen, stringify as yamlText } from 'yaml';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { eigeneRolleAnlegen, kontoRolleVergeben } from '../src/auth/eigene-rollen-speicher.js';
import type { SitzungLesen } from '../src/auth/zwei-faktor-tor.js';
import { kontoZugangLesen } from '../src/ereignisse/konto-zugang.js';
import { manifestPruefen } from '../src/module/manifest/schema.js';
import { modulEinspielen } from '../src/module/modul-speicher.js';
import { posteingangTeileLesen } from '../src/posteingang/lesen.js';
import { buildApp } from '../src/server/app.js';
import { fachMigrationenEinspielen } from '../scripts/dev/fach-migrationen.js';
import { formular, FORMULAR_KOPF, kontenLoeschen, sperrenLeeren } from './hilfen.js';
import { viewZugangErstellen } from '../src/module/view-zugang.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;
const VIEW_SQL = readFileSync('docs/demo/v_modul_auswahl.sql', 'utf8');
const BLOCK = (yamlParsen(readFileSync('docs/demo/auswahl.cockpit.yaml', 'utf8')) as { cockpit: Record<string, unknown> }).cockpit;
const MIT_FAKTOR: SitzungLesen = () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true });
const HOST = 'cockpit.example.org';
const HERKUNFT = { host: HOST, origin: `https://${HOST}` };
const RECHT = 'auswahl_entscheiden';

interface Person {
  readonly id: string;
  readonly name: string;
  readonly rolle: Rolle;
}

const CARLA: Person = { id: 'konto-carla', name: 'Carla Conrad', rolle: 'betriebs_admin' };
const MIA: Person = { id: 'konto-mia', name: 'Mia Muster', rolle: 'betrieb_mitarbeiter' };

/** Der Block der Auswahl mit Recht an der Entscheidung, als Aufgabe, auch für Mitarbeiter sichtbar. */
function blockMitRecht(): Record<string, unknown> {
  const entscheidung = BLOCK.entscheidung as Record<string, unknown>;
  return { ...BLOCK, rollen: ['betriebs_admin', 'betrieb_mitarbeiter'], uebersicht: { kurztext: 'plattform' }, entscheidung: { ...entscheidung, recht: RECHT, aufgabe: true } };
}

function manifest(): Record<string, unknown> {
  return {
    manifest: 1,
    kennung: 'auswahl',
    name: 'Auswahl',
    version: '1.0.0',
    lizenz: 'Apache-2.0',
    herausgeber: 'Beispiel',
    kern: '>=1.0.0',
    gruppe: { kennung: 'module', name: 'Module' },
    menue: [{ kennung: 'start', text: 'Auswahl', pfad: '/module/auswahl' }],
    widgets: [],
    einstellungen: [],
    rechte: [{ kennung: RECHT, name: 'Auswahl entscheiden', beschreibung: 'Darf über Vorschläge entscheiden' }],
    agenten: [],
    ereignisse: [],
    ansicht: blockMitRecht(),
  };
}

describe.skipIf(!datenbankUrl)('Modulrechte (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let wer: Person;
  let vorgang: string;

  const detail = (): string => `/module/auswahl/${vorgang}`;

  async function seite(als: Person): Promise<string> {
    wer = als;
    return (await app.inject({ method: 'GET', url: detail(), headers: { host: HOST } })).body;
  }

  /** Die versteckten Felder des Formulars „entscheiden“ für einen Wert. */
  function felder(html: string, wert: string): Record<string, string> | undefined {
    for (const treffer of html.matchAll(new RegExp(`<form method="post" action="${detail()}/entscheiden">([\\s\\S]*?)</form>`, 'g'))) {
      const werte: Record<string, string> = {};
      for (const feld of (treffer[1] ?? '').matchAll(/<input type="hidden" name="([a-z]+)" value="([^"]*)">/g)) {
        werte[feld[1] ?? ''] = feld[2] ?? '';
      }
      if (werte.wert === wert) {
        return werte;
      }
    }
    return undefined;
  }

  /** Die versteckten Felder des Formulars „Zurücknehmen“, wenn die Seite es zeigt. */
  function zurueckFelder(html: string): Record<string, string> | undefined {
    const treffer = new RegExp(`<form method="post" action="${detail()}/entscheidung-zuruecknehmen">([\\s\\S]*?)</form>`).exec(html);
    if (treffer === null) {
      return undefined;
    }
    return Object.fromEntries([...(treffer[1] ?? '').matchAll(/<input type="hidden" name="([a-z]+)" value="([^"]*)">/g)].map((feld) => [feld[1] ?? '', feld[2] ?? '']));
  }

  async function entscheiden(als: Person, werte: Record<string, string>) {
    wer = als;
    const antwort = await app.inject({ method: 'POST', url: `${detail()}/entscheiden`, headers: { ...FORMULAR_KOPF, ...HERKUNFT }, payload: formular(werte) });
    return antwort.statusCode;
  }

  async function gespeichert(): Promise<number> {
    return (await pool.query('SELECT 1 FROM cockpit.entscheidung WHERE vorgang_id = $1', [vorgang])).rowCount ?? 0;
  }

  async function aufgabeBei(person: Person): Promise<boolean> {
    const jetzt = new Date();
    const zugang = await kontoZugangLesen(pool, person.id, false, jetzt);
    const teile = await posteingangTeileLesen(pool, viewZugangErstellen({ kern: pool }), zugang, jetzt);
    return (teile?.freigabe?.eintraege ?? []).some((eintrag) => eintrag.kennung === 'auswahl');
  }

  async function rolleGeben(person: Person): Promise<void> {
    const rolleId = await eigeneRolleAnlegen(pool, { name: 'Auswahl', rechte: [`auswahl.${RECHT}`], module: [], von: CARLA.id });
    await kontoRolleVergeben(pool, person.id, rolleId, CARLA.id);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_auswahl');
    await pool.query('DROP SCHEMA IF EXISTS auswahl CASCADE');
    await fachMigrationenEinspielen(pool, 'docs/demo/fach/auswahl', 'test');
    await pool.query(VIEW_SQL);
    const basis = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle: wer.rolle, zweiterFaktorAktiv: true, benutzerId: wer.id });
    app = buildApp({ nodeEnv: 'test' }, { pool, jetzt: () => new Date(), sitzungLesen: MIT_FAKTOR, zugangLesen: basis });
    await app.ready();
  });

  beforeEach(async () => {
    wer = CARLA;
    await sperrenLeeren(pool);
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('TRUNCATE auswahl.schritt, auswahl.treffer RESTART IDENTITY');
    for (const person of [CARLA, MIA]) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle, "twoFactorEnabled") VALUES ($1, $2, $3, true, $4, true)`, [
        person.id,
        person.name,
        `${person.id}@example.org`,
        person.rolle,
      ]);
    }
    const geprueft = manifestPruefen(manifest());
    if (!geprueft.ok) {
      throw new Error(geprueft.grund);
    }
    const eingespielt = await modulEinspielen(pool, { rohtext: yamlText(manifest()), manifest: geprueft.manifest, akteur: 'konsole' });
    if (!eingespielt.ok) {
      throw new Error(eingespielt.grund);
    }
    vorgang =
      (
        await pool.query<{ id: string }>(
          `INSERT INTO auswahl.treffer (url, plattform, titel, quelle) VALUES ('https://portal-a.example.com/vorschlag/1', 'portal-a', 'Beispiel-Vorschlag', 'manuell') RETURNING id::text`,
        )
      ).rows[0]?.id ?? '';
  });

  afterAll(async () => {
    await app.close();
    await sperrenLeeren(pool);
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_auswahl');
    await pool.query('DROP SCHEMA IF EXISTS auswahl CASCADE');
    await pool.end();
  });

  it('der Betriebs-Admin entscheidet ohne eigene Rolle (F4)', async () => {
    const werte = felder(await seite(CARLA), 'interessant');

    expect(werte).toBeDefined();
    expect(await entscheiden(CARLA, werte ?? {})).toBe(303);
    expect(await gespeichert()).toBe(1);
  });

  it('ein Mitarbeiter ohne Recht sieht die Karte ohne Knöpfe; schickt er das Formular per Hand, gibt es 403 und nichts wird gespeichert', async () => {
    const html = await seite(MIA);
    const vonCarla = felder(await seite(CARLA), 'interessant') ?? {};

    expect(html).toContain('Deine Entscheidung');
    expect(felder(html, 'interessant')).toBeUndefined();
    expect(await entscheiden(MIA, vonCarla)).toBe(403);
    expect(await entscheiden(MIA, { wert: 'interessant', erwartet: 'offen', bis: '0', token: 'x' })).toBe(403);
    expect(await gespeichert()).toBe(0);
  });

  it('ein Mitarbeiter ohne Recht nimmt mit den Formularfeldern einer anderen Person nicht zurück: 403, die Entscheidung gilt weiter', async () => {
    await entscheiden(CARLA, felder(await seite(CARLA), 'interessant') ?? {});
    const zurueck = zurueckFelder(await seite(CARLA));

    expect(zurueck).toBeDefined();
    expect(zurueckFelder(await seite(MIA))).toBeUndefined();
    wer = MIA;
    const antwort = await app.inject({
      method: 'POST',
      url: `${detail()}/entscheidung-zuruecknehmen`,
      headers: { ...FORMULAR_KOPF, ...HERKUNFT },
      payload: formular(zurueck ?? {}),
    });

    expect(antwort.statusCode).toBe(403);
    expect((await pool.query('SELECT wert FROM cockpit.entscheidung WHERE vorgang_id = $1 AND zurueckgenommen_am IS NULL', [vorgang])).rows).toEqual([{ wert: 'interessant' }]);
  });

  it('ein Mitarbeiter mit einer eigenen Rolle, die das Recht bündelt, entscheidet', async () => {
    await rolleGeben(MIA);
    const werte = felder(await seite(MIA), 'interessant');

    expect(werte).toBeDefined();
    expect(await entscheiden(MIA, werte ?? {})).toBe(303);
    expect(await gespeichert()).toBe(1);
  });

  it('zeigt an der Aufgabe einen Kurztext, der ein Datum ist, als TT.MM.JJJJ (COPI-280)', async () => {
    await pool.query(`UPDATE auswahl.treffer SET plattform = '2026-12-30'`);
    const jetzt = new Date();
    const teile = await posteingangTeileLesen(pool, viewZugangErstellen({ kern: pool }), await kontoZugangLesen(pool, CARLA.id, false, jetzt), jetzt);

    expect(teile?.freigabe?.eintraege.find((eintrag) => eintrag.kennung === 'auswahl')?.anriss).toBe('30.12.2026');
  });

  it('die offene Zeile ist eine Aufgabe unter „Freigaben“ nur für Konten mit dem Recht', async () => {
    expect(await aufgabeBei(CARLA)).toBe(true);
    expect(await aufgabeBei(MIA)).toBe(false);

    await rolleGeben(MIA);

    expect(await aufgabeBei(MIA)).toBe(true);
  });

  it('ein Block ohne Manifest mit recht wird beim Einspielen abgelehnt', async () => {
    const ergebnis = await modulEinspielen(pool, { rohtext: yamlText({ cockpit: { ...blockMitRecht(), kennung: 'auswahl-zwei' } }), akteur: 'konsole' });

    expect(ergebnis).toEqual({ ok: false, grund: expect.stringContaining('entscheidung.recht: nur mit Modul-Manifest möglich') as string });
    expect((await pool.query("SELECT 1 FROM cockpit.modul WHERE kennung = 'auswahl-zwei'")).rowCount).toBe(0);
  });
});
