/**
 * Die Start-Prüfung als echter Prozess (COPI-31): `src/server/index.ts`, so wie das Image ihn
 * startet. Läuft nur, wenn `TEST_DATABASE_URL` gesetzt ist; jeder Test bekommt eine eigene, leere
 * Datenbank.
 *
 * Der Befund aus COPI-24: auf einer leeren Datenbank brach der Container mit
 * `relation "cockpit.user" does not exist` ab — ein SQL-Fehler mitten im Start, der nicht sagt, was
 * zu tun ist. Jetzt bricht er **vor allem anderen** ab (Exit-Code 3) und nennt Migration und
 * Befehl; mit vollständigem Schema startet er und antwortet auf `/gesund`.
 *
 * Dem Prozess wird eine ausdrücklich kleine Umgebung mitgegeben: er erbt nichts vom Test,
 * insbesondere keine `DATABASE_URL` der Entwicklung.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationenAnwenden, migrationenLaden } from '../src/datenbank/migrationen.js';
import { standSchreiben, zugaengeSchreiben, type CodeEintrag } from '../src/module/code/verzeichnis.js';
import { eingriffIn, protokollSchreibenScheitern } from './hilfen.js';
import { KENNUNG } from './installer-hilfen.js';
import { leereDatenbankAnlegen, type LeereDatenbank, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { codeOrdnerEntfernen, codePaket, leererOrdner, mitDateien, paketAblegen } from './modul-code-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;
const wurzel = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Prozess {
  readonly kind: ChildProcess;
  readonly stdout: () => string;
  readonly stderr: () => string;
  /** Wartet auf das Ende und liefert den Exit-Code. */
  beendet(millisekunden: number): Promise<number | null>;
}

/** Ein freier Port: der Test fragt das Betriebssystem, statt einen festen zu raten. */
async function freierPort(): Promise<number> {
  return new Promise((ok, fehler) => {
    const server = createServer();
    server.once('error', fehler);
    server.listen(0, '127.0.0.1', () => {
      const adresse = server.address();
      const port = typeof adresse === 'object' && adresse !== null ? adresse.port : 0;
      server.close(() => ok(port));
    });
  });
}

describe.skipIf(!datenbankUrl)('Start-Prüfung als Prozess (echte Datenbank)', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
  let datenbank: LeereDatenbank;
  const prozesse: ChildProcess[] = [];

  beforeEach(async () => {
    datenbank = await leereDatenbankAnlegen(datenbankUrl ?? '');
  });

  afterEach(async () => {
    for (const kind of prozesse.splice(0)) {
      kind.kill('SIGKILL');
    }
    await datenbank.aufraeumen();
  });

  async function starten(port: number, zusatz: Record<string, string> = {}): Promise<Prozess> {
    const kind = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
      cwd: wurzel,
      env: {
        PATH: process.env.PATH ?? '',
        DATABASE_URL: datenbank.url,
        PORT: String(port),
        HOST: '127.0.0.1',
        BETTER_AUTH_SECRET: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge',
        ...zusatz,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    prozesse.push(kind);
    let stdout = '';
    let stderr = '';
    kind.stdout.on('data', (stueck: Buffer) => {
      stdout += stueck.toString();
    });
    kind.stderr.on('data', (stueck: Buffer) => {
      stderr += stueck.toString();
    });
    return {
      kind,
      stdout: () => stdout,
      stderr: () => stderr,
      beendet: (millisekunden) =>
        new Promise((ok, fehler) => {
          if (kind.exitCode !== null) {
            ok(kind.exitCode);
            return;
          }
          const zeit = setTimeout(() => fehler(new Error(`Der Prozess endete nicht innerhalb von ${String(millisekunden)} ms`)), millisekunden);
          kind.once('exit', (code) => {
            clearTimeout(zeit);
            ok(code);
          });
        }),
    };
  }

  /** Fragt `/gesund`, bis es antwortet oder der Prozess endet. */
  async function gesundAbwarten(port: number, prozess: Prozess): Promise<number> {
    const ende = Date.now() + 30_000;
    while (Date.now() < ende) {
      if (prozess.kind.exitCode !== null) {
        throw new Error(`Der Prozess endete vorzeitig (Exit ${String(prozess.kind.exitCode)}): ${prozess.stderr()}`);
      }
      try {
        const antwort = await fetch(`http://127.0.0.1:${String(port)}/gesund`);
        return antwort.status;
      } catch {
        await new Promise((weiter) => setTimeout(weiter, 200));
      }
    }
    throw new Error('Keine Antwort auf /gesund');
  }

  it('startet auf einer leeren Datenbank nicht und sagt klar, was fehlt: Exit 3, keine SQL-Fehlermeldung', async () => {
    const anzahl = (await migrationenLaden()).length;
    const prozess = await starten(await freierPort());

    const code = await prozess.beendet(30_000);

    expect(code).toBe(3);
    expect(prozess.stderr()).toContain(
      `Das Schema cockpit fehlt in der Datenbank. Migration 0001_init ausstehend (und ${String(anzahl - 1)} weitere).`,
    );
    expect(prozess.stderr()).toContain('docker compose run --rm cockpit node dist/cli/index.js migrieren');
    // Das war der Fehler aus COPI-24: ein SQL-Fehler mitten im Start.
    expect(prozess.stderr() + prozess.stdout()).not.toContain('does not exist');
  });

  it('startet nicht, solange eine Migration aussteht, und nennt genau diese', async () => {
    const pool = datenbank.neuerPool();
    await migrationenAnwenden(pool);
    const alle = await migrationenLaden();
    const letzte = alle[alle.length - 1]?.id ?? '';
    await pool.query('DELETE FROM cockpit.schema_migrations WHERE id = $1', [letzte]);
    const prozess = await starten(await freierPort());

    const code = await prozess.beendet(30_000);

    expect(code).toBe(3);
    expect(prozess.stderr()).toContain(`Migration ${letzte} ausstehend.`);
  });

  it('startet mit vollständigem Schema, antwortet auf /gesund und gibt das Erststart-Token aus', async () => {
    await migrationenAnwenden(datenbank.neuerPool());
    const port = await freierPort();
    const prozess = await starten(port);

    const status = await gesundAbwarten(port, prozess);

    expect(status).toBe(200);
    // Auf einer frischen Instanz ohne Konto gibt das Cockpit beim Start das Token für den Betreuer aus.
    expect(prozess.stdout()).toContain('/erststart/');
    expect(prozess.stderr()).not.toContain('ausstehend');
  });

  describe('Selbstmeldung (COPI-39)', () => {
    const DIGEST = `sha256:${'c3'.repeat(32)}`;

    async function instanz(): Promise<unknown[]> {
      const ergebnis = await datenbank.neuerPool().query('SELECT version, digest, gestartet_am FROM cockpit.instanz');
      return ergebnis.rows;
    }

    it('schreibt beim Start Version (gebacken, mit Commit) und Digest (aus der Umgebung) in cockpit.instanz, bevor es antwortet', async () => {
      await migrationenAnwenden(datenbank.neuerPool());
      const port = await freierPort();
      const vorher = Date.now();
      const prozess = await starten(port, {
        COCKPIT_VERSION: '1.4.0',
        COCKPIT_COMMIT: '0123456789abcdef0123456789abcdef01234567',
        COCKPIT_IMAGE_DIGEST: DIGEST,
      });

      // Wer auf /gesund antwortet, hat sich schon gemeldet: die Meldung kommt vor dem Lauschen.
      await gesundAbwarten(port, prozess);

      const zeilen = (await instanz()) as { version: string; digest: string | null; gestartet_am: Date }[];
      expect(zeilen).toHaveLength(1);
      expect(zeilen[0]?.version).toBe('1.4.0+0123456');
      expect(zeilen[0]?.digest).toBe(DIGEST);
      expect(zeilen[0]?.gestartet_am.getTime()).toBeGreaterThanOrEqual(vorher - 1000);
    });

    it('belegt beim Start ein laufendes Update als erledigt, wenn es selbst dessen Ziel ist (COPI-41)', async () => {
      const pool = datenbank.neuerPool();
      await migrationenAnwenden(pool);
      const id = await eingriffIn(pool, 'laeuft', { ziel: DIGEST, zielVersion: '1.5.0' });
      const port = await freierPort();
      const prozess = await starten(port, {
        COCKPIT_VERSION: '1.5.0',
        COCKPIT_COMMIT: '0123456789abcdef0123456789abcdef01234567',
        COCKPIT_IMAGE_DIGEST: DIGEST,
      });

      await gesundAbwarten(port, prozess);

      const status = async (): Promise<string | undefined> => (await pool.query<{ status: string }>('SELECT status FROM cockpit.eingriff WHERE id = $1', [id])).rows[0]?.status;
      await expect.poll(status).toBe('erledigt');
      await expect.poll(() => prozess.stdout()).toContain('Update belegt');
    });

    it('belegt nichts, wenn der Port belegt ist: erledigt ist ein Update erst, wenn das Cockpit Anfragen annimmt (COPI-261)', async () => {
      const pool = datenbank.neuerPool();
      await migrationenAnwenden(pool);
      const id = await eingriffIn(pool, 'laeuft', { ziel: DIGEST, zielVersion: '1.5.0' });
      const port = await freierPort();
      const belegt = createServer();
      await new Promise<void>((weiter) => belegt.listen(port, '127.0.0.1', weiter));
      try {
        const prozess = await starten(port, { COCKPIT_VERSION: '1.5.0', COCKPIT_IMAGE_DIGEST: DIGEST });

        expect(await prozess.beendet(30_000)).toBe(1);
      } finally {
        belegt.close();
      }

      const zeile = await pool.query<{ status: string }>('SELECT status FROM cockpit.eingriff WHERE id = $1', [id]);
      expect(zeile.rows[0]?.status).toBe('laeuft');
      // Gemeldet hat es sich trotzdem: die Meldung bleibt vor dem Lauschen.
      expect(await instanz()).toHaveLength(1);
    });

    it('endet mit Exit 1, wenn der Erfolgsbeleg scheitert: der Eingriff bleibt in „laeuft" (COPI-261)', async () => {
      const pool = datenbank.neuerPool();
      await migrationenAnwenden(pool);
      const id = await eingriffIn(pool, 'laeuft', { ziel: DIGEST, zielVersion: '1.5.0' });
      await protokollSchreibenScheitern(pool, 'update_erledigt');
      const prozess = await starten(await freierPort(), { COCKPIT_VERSION: '1.5.0', COCKPIT_IMAGE_DIGEST: DIGEST });

      expect(await prozess.beendet(30_000)).toBe(1);

      // Gescheitert ist der Beleg, nach dem Lauschen, nicht schon der Start davor.
      expect(prozess.stdout()).toContain('Cockpit hört auf');
      const zeile = await pool.query<{ status: string }>('SELECT status FROM cockpit.eingriff WHERE id = $1', [id]);
      expect(zeile.rows[0]?.status).toBe('laeuft');
    });

    it('meldet ohne Build-Argumente die Version aus package.json als „lokal" und keinen Digest', async () => {
      await migrationenAnwenden(datenbank.neuerPool());
      const port = await freierPort();
      const prozess = await starten(port);

      await gesundAbwarten(port, prozess);

      const zeilen = (await instanz()) as { version: string; digest: string | null }[];
      expect(zeilen).toHaveLength(1);
      expect(zeilen[0]?.version).toMatch(/^\d+\.\d+\.\d+\+lokal$/);
      expect(zeilen[0]?.digest).toBeNull();
    });

    it('startet mit einem kaputten Digest, lässt ihn leer und sagt es im Log, ohne den Wert zu nennen', async () => {
      await migrationenAnwenden(datenbank.neuerPool());
      const port = await freierPort();
      const prozess = await starten(port, { COCKPIT_IMAGE_DIGEST: '<DIGEST>-NICHT-ERSETZT' });

      await gesundAbwarten(port, prozess);

      const zeilen = (await instanz()) as { digest: string | null }[];
      expect(zeilen[0]?.digest).toBeNull();
      expect(prozess.stdout()).toContain('COCKPIT_IMAGE_DIGEST ist kein vollständiger sha256-Digest und bleibt leer.');
      expect(prozess.stdout() + prozess.stderr()).not.toContain('NICHT-ERSETZT');
    });
  });

  it('startet auch mit einer Datenbank, die neuer ist als das Image, und warnt', async () => {
    const pool = datenbank.neuerPool();
    await migrationenAnwenden(pool);
    await pool.query(`INSERT INTO cockpit.schema_migrations (id) VALUES ('9999_aus_der_zukunft')`);
    const port = await freierPort();
    const prozess = await starten(port);

    const status = await gesundAbwarten(port, prozess);

    expect(status).toBe(200);
    expect(prozess.stdout()).toContain('9999_aus_der_zukunft');
  });

  describe('Modulverzeichnis und Aufseher (COPI-261)', () => {
    const PASSWORT = 'geheim-im-zugang';
    const GUT = "export default { routen: [{ methode: 'GET', pfad: '/', bearbeiten: async () => ({ art: 'nicht-gefunden' }) }] };\n";
    let verzeichnis: string;

    beforeEach(async () => {
      const pool = datenbank.neuerPool();
      await migrationenAnwenden(pool);
      await pool.query(`DROP ROLE IF EXISTS codemodul_code; CREATE ROLE codemodul_code LOGIN PASSWORD '${PASSWORT}'`);
      verzeichnis = leererOrdner();
      await zugaengeSchreiben(verzeichnis, new Map([[KENNUNG, { rolle: 'codemodul_code', passwort: PASSWORT }]]));
    });

    afterEach(async () => {
      codeOrdnerEntfernen();
      await datenbank.neuerPool().query('DROP ROLE codemodul_code');
    });

    function ablegen(einstieg: string): CodeEintrag {
      return paketAblegen(verzeichnis, mitDateien(codePaket(), { 'code/index.mjs': einstieg }));
    }

    async function umschalten(...module: CodeEintrag[]): Promise<string> {
      const nummer = randomUUID();
      await standSchreiben(verzeichnis, { nummer, module });
      return nummer;
    }

    /** Die Prozesse, die bisher gelauscht haben. */
    function lauschende({ stdout }: Prozess): number[] {
      return stdout().split('\n').filter((zeile) => zeile.includes('Cockpit hört auf')).map((zeile) => (JSON.parse(zeile) as { pid: number }).pid);
    }

    /** Wartet, bis sich ein Start mit diesem Stand als lauschend gemeldet hat, und nennt die Meldungen zu seinen Modulen. */
    async function meldungen(nummer: string): Promise<{ kennung: string; status: string; grund: string | null }[]> {
      const pool = datenbank.neuerPool();
      const lesen = async () =>
        (await pool.query<{ kennung: string; status: string; grund: string | null }>('SELECT kennung, status, grund FROM cockpit.modul_code_meldung WHERE stand_nummer = $1 ORDER BY id', [nummer])).rows;
      await expect.poll(async () => (await lesen()).at(-1)?.kennung, { timeout: 30_000 }).toBeNull();
      return (await lesen()).slice(0, -1);
    }

    const umgebung = (zusatz: Record<string, string> = {}) => ({ COCKPIT_MODULVERZEICHNIS: verzeichnis, COCKPIT_FREMDER_CODE: 'beispiel/modul', ...zusatz });

    it('startet ohne COCKPIT_MODULVERZEICHNIS keinen zweiten Prozess und meldet nichts', async () => {
      const port = await freierPort();
      const prozess = await starten(port);
      await gesundAbwarten(port, prozess);
      await expect.poll(() => lauschende(prozess)).toEqual([prozess.kind.pid]);

      expect((await datenbank.neuerPool().query('SELECT 1 FROM cockpit.modul_code_meldung')).rows).toEqual([]);
    });

    it('lädt ein Modul im Kind, übersteht dessen vergessene Ablehnung und endet bei SIGTERM ganz', async () => {
      const nummer = await umschalten(ablegen(`${GUT}setTimeout(() => void Promise.reject(new TypeError('${PASSWORT}')), 500);`));
      const port = await freierPort();
      const prozess = await starten(port, umgebung());

      expect(await meldungen(nummer)).toEqual([{ kennung: KENNUNG, status: 'geladen', grund: null }]);
      await expect.poll(prozess.stdout).toContain('unbehandelte Ablehnung');
      expect(prozess.stdout()).toMatch(/"stapel":\["at [^"]*code\/index\.mjs/);
      expect(await gesundAbwarten(port, prozess)).toBe(200);
      const [kind] = lauschende(prozess);
      expect(kind).not.toBe(prozess.kind.pid);
      prozess.kind.kill('SIGTERM');

      expect(await prozess.beendet(15_000)).toBe(0);
      expect(() => process.kill(kind ?? 0, 0)).toThrow(/ESRCH/);
      expect(prozess.stdout()).toContain('"grund":"TypeError"');
      expect(prozess.stdout() + prozess.stderr()).not.toContain(PASSWORT);
    });

    it('startet auch mit einem kaputten Modul, meldet den Grund und lädt nach dem Umschalten das nächste Paket', async () => {
      const kaputt = await umschalten(ablegen('export default {'));
      const port = await freierPort();
      const prozess = await starten(port, umgebung());
      expect(await meldungen(kaputt)).toEqual([{ kennung: KENNUNG, status: 'gescheitert', grund: 'Der Code ließ sich nicht laden (SyntaxError).' }]);
      expect(await gesundAbwarten(port, prozess)).toBe(200);

      const heil = await umschalten(ablegen(GUT));

      expect(await meldungen(heil)).toEqual([{ kennung: KENNUNG, status: 'geladen', grund: null }]);
      expect(new Set(lauschende(prozess)).size).toBe(2);
    });

    it('meldet eine abgelehnte Anmeldung als solche und läuft ohne das Modul', async () => {
      await zugaengeSchreiben(verzeichnis, new Map([[KENNUNG, { rolle: 'codemodul_code', passwort: 'ein-altes' }]]));
      const nummer = await umschalten(ablegen(GUT));
      const port = await freierPort();
      const prozess = await starten(port, umgebung());

      expect(await meldungen(nummer)).toEqual([{ kennung: KENNUNG, status: 'gescheitert', grund: 'Die Datenbank lehnt die Anmeldung als Rolle codemodul_code ab.' }]);
      const { rows } = await datenbank.neuerPool().query('SELECT grund_art FROM cockpit.modul_code_meldung WHERE kennung IS NOT NULL');
      expect(rows).toEqual([{ grund_art: 'anmeldung' }]);
      expect(await gesundAbwarten(port, prozess)).toBe(200);
      expect(prozess.stdout() + prozess.stderr()).not.toContain('ein-altes');
    });

    it('lädt mit COCKPIT_CODE_AUS=ja nichts und sagt, wer den Code abgeschaltet hat', async () => {
      const nummer = await umschalten(ablegen(GUT));
      await starten(await freierPort(), umgebung({ COCKPIT_CODE_AUS: 'ja' }));

      expect(await meldungen(nummer)).toEqual([{ kennung: KENNUNG, status: 'gescheitert', grund: 'Der Code ist auf dem Server abgeschaltet (COCKPIT_CODE_AUS).' }]);
    });

    it('schaltet ein Modul ab, dessen Code das Cockpit dreimal beendet, und läuft ohne ihn weiter', async () => {
      const nummer = await umschalten(ablegen(`process.exit(1);`));
      const port = await freierPort();
      const prozess = await starten(port, umgebung());

      expect(await meldungen(nummer)).toEqual([
        { kennung: KENNUNG, status: 'gescheitert', grund: 'Der Code ist nach drei Abstürzen in fünf Minuten abgeschaltet, bis sich die installierten Module ändern.' },
      ]);
      expect(await gesundAbwarten(port, prozess)).toBe(200);
    });

    it('schaltet auch ein Modul ab, dessen Code mit 3 endet', async () => {
      const nummer = await umschalten(ablegen(`process.exit(3);`));
      const port = await freierPort();
      const prozess = await starten(port, umgebung());

      expect((await meldungen(nummer))[0]?.grund).toContain('nach drei Abstürzen');
      expect(await gesundAbwarten(port, prozess)).toBe(200);
      expect(prozess.stderr()).not.toContain('COCKPIT STARTET NICHT');
    });

    it('endet ohne Datenbank sofort, statt Abstürze zu zählen', async () => {
      await umschalten(ablegen(GUT));
      const prozess = await starten(await freierPort(), umgebung({ DATABASE_URL: `postgres://niemand@127.0.0.1:${String(await freierPort())}/cockpit` }));

      expect(await prozess.beendet(30_000)).toBe(1);
      expect(prozess.stderr().match(/COCKPIT STARTET NICHT/g)).toHaveLength(1);
      expect(prozess.stdout()).not.toContain('Abstürze');
    });

    it('schließt bei SIGTERM die Anwendung, auch wenn eine Verbindung offen bleibt', async () => {
      await umschalten(ablegen(`${GUT}process.on('exit', (code) => console.log('Ende mit', code));`));
      const port = await freierPort();
      const prozess = await starten(port, umgebung());
      await gesundAbwarten(port, prozess);
      const offen = connect(port, '127.0.0.1');
      offen.on('error', () => undefined);
      await new Promise<void>((weiter) => offen.write('GET /gesund HTTP/1.1\r\nHost: x\r\n', () => weiter()));
      prozess.kind.kill('SIGTERM');

      expect(await prozess.beendet(15_000)).toBe(0);
      expect(prozess.stdout()).toContain('Cockpit beendet');
      expect(prozess.stdout()).toContain('Ende mit 0');
      offen.destroy();
    });

    it('warnt auch im Kind einmal, wenn die Datenbank neuer ist als das Image', async () => {
      await datenbank.neuerPool().query(`INSERT INTO cockpit.schema_migrations (id) VALUES ('9999_aus_der_zukunft')`);
      const port = await freierPort();
      const prozess = await starten(port, umgebung());
      await gesundAbwarten(port, prozess);

      expect(prozess.stdout().match(/9999_aus_der_zukunft/g)).toHaveLength(1);
    });

    it('startet mit einem unlesbaren Stand ohne Module und sagt es im Log', async () => {
      writeFileSync(path.join(verzeichnis, 'stand.json'), '{"nummer":');
      const port = await freierPort();
      const prozess = await starten(port, umgebung());

      expect(await meldungen('')).toEqual([]);
      expect(prozess.stdout()).toContain('stand.json ist nicht lesbar');
    });

    it('endet mit 3 statt neu zu starten, wenn eine Migration aussteht', async () => {
      await datenbank.neuerPool().query('DELETE FROM cockpit.schema_migrations WHERE id = (SELECT max(id) FROM cockpit.schema_migrations)');
      const prozess = await starten(await freierPort(), umgebung());

      expect(await prozess.beendet(30_000)).toBe(3);
      expect(prozess.stderr().match(/COCKPIT STARTET NICHT/g)).toHaveLength(1);
    });
  });
});
