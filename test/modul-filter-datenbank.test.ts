/**
 * Filter in Modullisten (COPI-260) gegen eine echte PostgreSQL: `?f_<spalte>=<wert>` auf `GET /module/:kennung` und
 * der Detailseite. Läuft nur mit `TEST_DATABASE_URL`; legt eine eigene Test-Tabelle samt View an.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Zugang } from '../src/auth/berechtigung.js';
import type { SitzungLesen } from '../src/auth/zwei-faktor-tor.js';
import { domainsEinsetzen, modulBlockPruefen } from '../src/module/block.js';
import { filterWerteLesen } from '../src/module/liste-detail.js';
import { modulEinspielen } from '../src/module/modul-speicher.js';
import { buildApp } from '../src/server/app.js';
import { viewZugangErstellen } from '../src/module/view-zugang.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;
const JETZT = new Date('2026-09-27T12:00:00.000Z');
const MIT_FAKTOR: SitzungLesen = () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true });
const ADMIN: Zugang = { angemeldet: true, rolle: 'betriebs_admin', zweiterFaktorAktiv: true, benutzerId: 'test' };

const SPALTEN = [
  { name: 'titel', label: 'Titel' },
  { name: 'status', label: 'Zustand' },
  { name: 'kanal', label: 'Kanal' },
  { name: 'region', label: 'Region', format: 'text' },
];

function block(aenderung: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kennung: 'filter',
    menuename: 'Vorgänge',
    ansicht: 'liste-detail',
    view: 'v_modul_test_filter',
    spalten: SPALTEN,
    filter: ['kanal', 'region', 'status'],
    rollen: ['betriebs_admin'],
    eingriffe: [],
    ...aenderung,
  };
}

interface Zeile {
  readonly id: string;
  readonly kanal?: string | null;
  readonly region?: string | null;
  readonly status?: string;
  readonly titel?: string;
}

/** Die Titel der Zeilen, die in der Liste bzw. als Kachel erscheinen. */
function titel(html: string): readonly string[] {
  return [...html.matchAll(/Vorgang-[a-z0-9]+/g)].map((treffer) => treffer[0]).filter((wert, stelle, alle) => alle.indexOf(wert) === stelle);
}

/** Derselbe Pool, nur scheitert jede Abfrage der Filterwerte (`SELECT DISTINCT`). */
function ohneFilterwerte(pool: pg.Pool): pg.Pool {
  const connect = async (): Promise<pg.PoolClient> => {
    const client = await pool.connect();
    return new Proxy(client, {
      get(ziel, name) {
        if (name === 'query') {
          return (sql: string, werte?: unknown[]) => (sql.startsWith('SELECT DISTINCT "') ? Promise.reject(new Error('Filterwerte kaputt')) : ziel.query(sql, werte));
        }
        const wert: unknown = Reflect.get(ziel, name);
        return typeof wert === 'function' ? wert.bind(ziel) : wert;
      },
    });
  };
  return new Proxy(pool, {
    get(ziel, name) {
      if (name === 'connect') {
        return connect;
      }
      const wert: unknown = Reflect.get(ziel, name);
      return typeof wert === 'function' ? wert.bind(ziel) : wert;
    },
  });
}

describe.skipIf(!datenbankUrl)('Filter in Modullisten (echte Datenbank)', () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    await pool.query(`
      CREATE TABLE cockpit.modul_filter_test_quelle (
        id              text        PRIMARY KEY,
        titel           text        NOT NULL,
        status          text        NOT NULL,
        kanal           text,
        region          text,
        aktualisiert_am timestamptz NOT NULL DEFAULT now()
      );
      CREATE VIEW cockpit.v_modul_test_filter AS
        SELECT id, titel, status, aktualisiert_am, kanal, region, 'Entwurfstext'::text AS entwurf, 1 AS fassung
          FROM cockpit.modul_filter_test_quelle;
    `);
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DELETE FROM cockpit.modul_filter_test_quelle');
  });

  afterAll(async () => {
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query(`
      DROP VIEW IF EXISTS cockpit.v_modul_test_filter;
      DROP TABLE IF EXISTS cockpit.modul_filter_test_quelle;
    `);
    await pool.end();
  });

  async function einspielen(aenderung?: Record<string, unknown>): Promise<void> {
    const ergebnis = await modulEinspielen(pool, { rohtext: JSON.stringify(block(aenderung)), akteur: 'konsole' });
    if (!ergebnis.ok) {
      throw new Error(ergebnis.grund);
    }
  }

  async function zeilen(...liste: readonly Zeile[]): Promise<void> {
    for (const zeile of liste) {
      await pool.query(`INSERT INTO cockpit.modul_filter_test_quelle (id, titel, status, kanal, region, aktualisiert_am) VALUES ($1, $2, $3, $4, $5, $6)`, [
        zeile.id,
        zeile.titel ?? `Vorgang-${zeile.id}`,
        zeile.status ?? 'gruen',
        zeile.kanal ?? null,
        zeile.region ?? null,
        JETZT,
      ]);
    }
  }

  async function grundbestand(): Promise<void> {
    await zeilen(
      { id: 'a', kanal: 'mail', region: 'nord' },
      { id: 'b', kanal: 'mail', region: 'süd', status: 'rot' },
      { id: 'c', kanal: 'telefon', region: 'nord' },
      { id: 'd', kanal: null, region: 'nord' },
    );
  }

  async function seite(url: string, datenbank: pg.Pool = pool) {
    const app: FastifyInstance = buildApp(
      { nodeEnv: 'test' },
      { pool: datenbank, jetzt: () => JETZT, sitzungLesen: MIT_FAKTOR, zugangLesen: () => Promise.resolve(ADMIN) },
    );
    try {
      const antwort = await app.inject({ method: 'GET', url });
      return { html: antwort.body, status: antwort.statusCode };
    } finally {
      await app.close();
    }
  }

  it('zeigt je Filter ein beschriftetes Auswahlfeld mit den Werten der View, „ohne Wert" zuerst', async () => {
    await einspielen();
    await grundbestand();

    const { html } = await seite('/module/filter');

    expect(html).toContain('<form method="get" action="/module/filter"');
    expect(html).toContain('<label for="filter-kanal">Kanal</label>');
    expect(html).toMatch(/<select id="filter-kanal" name="f_kanal"[^>]*>\s*<option value="">Alle<\/option>\s*<option value="-">ohne Wert<\/option>\s*<option value="mail">mail<\/option>\s*<option value="telefon">telefon<\/option>\s*<\/select>/);
    expect(html).toContain('<option value="rot">Störung</option>');
    expect(html).toContain('>Filtern</button>');
    expect(html).not.toContain('Filter aufheben');
    expect(titel(html)).toHaveLength(4);
  });

  it('filtert nach einem Wert, merkt sich die Auswahl und bietet „Filter aufheben" an', async () => {
    await einspielen();
    await grundbestand();

    const { html } = await seite('/module/filter?f_kanal=mail');

    expect(titel(html)).toEqual(['Vorgang-b', 'Vorgang-a']);
    expect(html).toContain('<option value="mail" selected>mail</option>');
    expect(html).toContain('<a href="/module/filter" class="abschnitt-link">Filter aufheben</a>');
  });

  it('verknüpft mehrere Filter mit UND, auch über die Pflichtspalte status', async () => {
    await einspielen();
    await grundbestand();

    expect(titel((await seite('/module/filter?f_kanal=mail&f_region=nord')).html)).toEqual(['Vorgang-a']);
    expect(titel((await seite('/module/filter?f_kanal=mail&f_status=rot')).html)).toEqual(['Vorgang-b']);
  });

  it('findet mit „-" die Zeilen ohne Wert', async () => {
    await einspielen();
    await grundbestand();

    const { html } = await seite('/module/filter?f_kanal=-');

    expect(titel(html)).toEqual(['Vorgang-d']);
    expect(html).toContain('<option value="-" selected>ohne Wert</option>');
  });

  it('filtert vor dem Limit: auch eine Zeile hinter den ersten 200 wird gefunden', async () => {
    await einspielen();
    await pool.query(`INSERT INTO cockpit.modul_filter_test_quelle (id, titel, status, kanal)
      SELECT 'r' || n, 'Vorgang-r' || n, 'rot', 'mail' FROM generate_series(1, 200) AS n`);
    await zeilen({ id: 'letzte', kanal: 'fax' });

    expect(titel((await seite('/module/filter')).html)).not.toContain('Vorgang-letzte');
    expect(titel((await seite('/module/filter?f_kanal=fax')).html)).toEqual(['Vorgang-letzte']);
  });

  it.each([
    ['unbekannt', 'brieftaube'],
    ['überlang', 'm'.repeat(201)],
    ['SQL', "mail' OR '1'='1"],
    ['ein Nullbyte', 'mail\u0000'],
  ])('zeigt bei einem Wert, der %s ist, eine leere Liste mit „Filter aufheben"', async (_name, wert) => {
    await einspielen();
    await grundbestand();

    const { html, status } = await seite(`/module/filter?f_kanal=${encodeURIComponent(wert)}`);

    expect(status).toBe(200);
    expect(titel(html)).toEqual([]);
    expect(html).toContain('Keine passenden Einträge');
    expect(html).toContain('Filter aufheben');
    expect(html).not.toContain('nicht verfügbar');
  });

  it('gibt den Text eines unbekannten Werts nur escaped aus', async () => {
    await einspielen();
    await grundbestand();

    const { html } = await seite(`/module/filter?f_kanal=${encodeURIComponent('"><script>x</script>')}`);

    expect(html).not.toContain('<script>x');
  });

  it('übergeht leere und mehrfach angegebene Parameter und nicht deklarierte Spalten', async () => {
    await einspielen({ filter: ['kanal'] });
    await grundbestand();

    for (const abfrage of ['f_kanal=', 'f_kanal=mail&f_kanal=telefon', 'f_region=nord', 'f_titel=x', `f_${encodeURIComponent('id" OR 1=1 --')}=x`]) {
      const { html, status } = await seite(`/module/filter?${abfrage}`);
      expect(status, abfrage).toBe(200);
      expect(titel(html), abfrage).toHaveLength(4);
      expect(html, abfrage).not.toContain('Filter aufheben');
    }
  });

  it('rendert einen Block ohne filter unverändert, auch mit f_-Parametern in der Adresse', async () => {
    await einspielen({ filter: undefined });
    await grundbestand();

    const ohne = (await seite('/module/filter')).html;
    const mit = (await seite('/module/filter?f_kanal=mail')).html;

    expect(titel(mit)).toHaveLength(4);
    expect(mit).not.toContain('<select');
    expect(mit).toContain('href="/module/filter/a"');
    expect(mit).not.toContain('Filter aufheben');
    expect(ohne).not.toContain('<form method="get"');
  });

  describe('Detailseite', () => {
    it('behält den Filter in den Zeilenlinks, in der linken Liste und beim Zurück', async () => {
      await einspielen();
      await grundbestand();

      const liste = (await seite('/module/filter?f_kanal=mail&f_region=nord')).html;
      expect(liste).toContain('href="/module/filter/a?f_kanal=mail&amp;f_region=nord"');

      const { html } = await seite('/module/filter/a?f_kanal=mail&f_region=nord');
      expect(titel(html)).toEqual(['Vorgang-a']);
      expect(html).toContain('href="/module/filter/a?f_kanal=mail&amp;f_region=nord"');
      expect(html).toContain('href="/module/filter?f_kanal=mail&amp;f_region=nord"');
      expect(html).toContain('<a href="/module/filter/a" class="abschnitt-link">Filter aufheben</a>');
    });

    it('zeigt die gewählte Zeile auch, wenn sie nicht zum Filter passt, aber nicht in der Liste', async () => {
      await einspielen();
      await grundbestand();

      const { html, status } = await seite('/module/filter/c?f_kanal=mail');

      expect(status).toBe(200);
      expect(html).toContain('Vorgang-c');
      expect(html).not.toContain('href="/module/filter/c?f_kanal=mail"');
      expect(html).toContain('href="/module/filter/a?f_kanal=mail"');
    });

    it('zeigt ohne passende Zeile links den Hinweis mit „Filter aufheben"', async () => {
      await einspielen();
      await grundbestand();

      const { html } = await seite('/module/filter/a?f_kanal=brieftaube');

      expect(html).toContain('Keine passenden Einträge');
      expect(html).toContain('<a href="/module/filter/a" class="abschnitt-link">Filter aufheben</a>');
    });

    it('behält den Filter in den Links der Freigabekarte', async () => {
      await einspielen({ eingriffe: ['antwort_freigeben'], freigabe: { entwurf: 'entwurf', fassung: 'fassung' } });
      await grundbestand();

      const offen = (await seite('/module/filter/a?f_kanal=mail')).html;
      expect(offen).toContain('href="/module/filter/a?bestaetigen=freigabe&amp;f_kanal=mail"');
      const bestaetigen = (await seite('/module/filter/a?bestaetigen=freigabe&f_kanal=mail')).html;
      expect(bestaetigen).toContain('href="/module/filter/a?f_kanal=mail"');
    });
  });

  it('lässt Filter und die Chips der Kacheln nebeneinander gelten', async () => {
    await einspielen({ darstellung: 'kacheln' });
    await grundbestand();

    const { html } = await seite('/module/filter?status=gruen&f_kanal=mail');

    expect(titel(html)).toEqual(['Vorgang-a']);
    expect(html).toContain('<input type="hidden" name="status" value="gruen">');
    expect(html).toContain('href="/module/filter?f_kanal=mail"');
    expect(html).toContain('href="/module/filter?status=rot&amp;f_kanal=mail"');
    expect(html).toContain('href="/module/filter/a?f_kanal=mail"');
    expect(html).toContain('<a href="/module/filter?status=gruen" class="abschnitt-link">Filter aufheben</a>');
    expect(html).toContain('Alle · 2');
  });

  it('meldet in den Kacheln eine leere Auswahl als „Keine passenden Einträge"', async () => {
    await einspielen({ darstellung: 'kacheln' });
    await grundbestand();

    const { html } = await seite('/module/filter?f_kanal=brieftaube');

    expect(html).toContain('Keine passenden Einträge');
  });

  it('zeigt die Liste auch, wenn sich die Filterwerte nicht lesen lassen', async () => {
    await einspielen();
    await grundbestand();

    const { html, status } = await seite('/module/filter', ohneFilterwerte(pool));

    expect(status).toBe(200);
    expect(titel(html)).toHaveLength(4);
    expect(html).toContain('<select id="filter-kanal"');
    expect(html).not.toContain('<option value="mail">');
  });

  it('liest je Spalte höchstens 100 Werte, alphabetisch, ohne unfilterbare', async () => {
    await pool.query(`INSERT INTO cockpit.modul_filter_test_quelle (id, titel, status, kanal)
      SELECT 'n' || n, 'Vorgang-n' || n, 'gruen', 'k' || lpad(n::text, 3, '0') FROM generate_series(1, 120) AS n`);
    await zeilen({ id: 'leer', kanal: '', region: '-' }, { id: 'lang', kanal: 'a'.repeat(201), region: 'ost' }, { id: 'ohne' });
    const geprueft = modulBlockPruefen(block());
    if (!geprueft.ok) {
      throw new Error(geprueft.grund);
    }

    const gelesen = await filterWerteLesen(viewZugangErstellen({ kern: pool }), { kennung: 'filter', block: domainsEinsetzen(geprueft.block, []), viewSchema: 'cockpit', installiert: false });

    const werte = gelesen.ok ? gelesen.wert : {};
    expect(werte.kanal).toHaveLength(100);
    expect(werte.kanal?.slice(0, 3)).toEqual([null, 'k001', 'k002']);
    expect(werte.region).toEqual([null, 'ost']);
    expect(werte.status).toEqual(['gruen']);
  });
});
