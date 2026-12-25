/**
 * Die Datenbankrollen eines installierten Moduls (COPI-261), verwaltet mit der Rolle des Installers (`CREATEROLE`, kein Superuser):
 *
 *   - `<schema>_modul` besitzt das Schema. Ihr SQL ist fremder Code und läuft nur auf einer Verbindung, die sich als diese Rolle
 *     **angemeldet** hat; aus `SET ROLE` käme es mit `RESET ROLE` wieder heraus. Anmelden kann sie sich nur während eines Laufs.
 *   - `<schema>_agent` gibt es, wenn das Manifest einen Agenten mit `datenbank: true` nennt; anmelden kann er sich erst nach `agent-zugang`.
 *   - `<schema>_code` gibt es, wenn das Manifest `code` nennt; als diese Rolle arbeitet der Code im laufenden Cockpit. Anmelden kann sie sich
 *     erst, wenn `codeZugangErneuern` ihr ein Passwort gab. Das bleibt über Updates gültig; gesperrt wird sie erst, wenn das Modul keinen
 *     Code mehr hat (`codeRolleSperren`).
 *
 * Der Installer selbst fasst kein Objekt des Moduls an. Passwörter gehen nur als SCRAM-Prüfwert an die Datenbank, damit sie auch in
 * deren Log und in `pg_stat_activity` nie im Klartext stehen.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { setTimeout as warten } from 'node:timers/promises';
import pg from 'pg';
import { inTransaktion } from '../datenbank/transaktion.js';

const { escapeIdentifier, escapeLiteral } = pg;

/** Die Namen, die `installer-sql` ohne andere Angabe anlegt. */
export const INSTALLER_ROLLE = 'cockpit_installer';
export const LESER_ROLLE = 'cockpit_leser';

/** `GRANT … WITH INHERIT FALSE, SET TRUE` gibt es ab PostgreSQL 16. */
const MINDESTVERSION = 16;

/** So lange versucht der Installer, eine Modulrolle zu sperren und ihre Sitzungen zu beenden. */
const SPERREN_MS = 10_000;

/** Eine andere Transaktion hält oder änderte die Zeile der Rolle (`lock_not_available`, „tuple concurrently updated“). */
const NOCHMAL: readonly (string | undefined)[] = ['55P03', 'XX000'];

const VERBINDEN_MS = 10_000;

/** Ein Grund, aus dem ein Lauf endet und den der Antrag nennt; alles andere ist eine Störung und geht an den Aufrufer. */
export class InstallationsFehler extends Error {
  constructor(meldung: string, optionen?: ErrorOptions) {
    super(meldung, optionen);
    this.name = 'InstallationsFehler';
  }
}

/** Netz oder Datenbank, nicht das Paket: geht an den Aufrufer, der Antrag bleibt in Arbeit. */
export class VerbindungsStoerung extends Error {}

/** SQLSTATE-Klassen, die „gerade nicht“ sagen. */
export const VORUEBERGEHEND = /^(?:08|53|57P)/;

/** Ohne SQLSTATE war es das Netz. */
export function istStoerung(fehler: unknown): boolean {
  return !(fehler instanceof pg.DatabaseError) || VORUEBERGEHEND.test(fehler.code ?? '');
}

export function modulRolleZu(schema: string): string {
  return `${schema}_modul`;
}

export function agentRolleZu(schema: string): string {
  return `${schema}_agent`;
}

export function codeRolleZu(schema: string): string {
  return `${schema}_code`;
}

function zufallsPasswort(): string {
  return randomBytes(32).toString('base64url');
}

/** Der Prüfwert, den PostgreSQL statt des Passworts speichert (RFC 5803). */
function scramPruefwert(passwort: string): string {
  const runden = 4096;
  const salz = randomBytes(16);
  const gesalzen = pbkdf2Sync(passwort, salz, runden, 32, 'sha256');
  const hmac = (text: string): Buffer => createHmac('sha256', gesalzen).update(text).digest();
  const gespeichert = createHash('sha256').update(hmac('Client Key')).digest('base64');
  return `SCRAM-SHA-256$${String(runden)}:${salz.toString('base64')}$${gespeichert}:${hmac('Server Key').toString('base64')}`;
}

/**
 * Dieselbe Adresse mit dieser Rolle. Der Treiber zieht `?user=` und `?password=` den Angaben vor dem `@` vor: Blieben sie stehen, meldete
 * sich das Modul als der an, dem die Adresse gehört. Ohne Rechner in der Adresse (`postgres:///…`, `socket:/…`) nimmt `URL` keine Rolle an,
 * und der Treiber fiele auf `PGUSER` zurück: Dann wirft es, ohne die Adresse zu nennen.
 */
export function adresseAlsRolle(url: string, rolle: string, passwort: string): string {
  if (URL.canParse(url)) {
    const adresse = new URL(url);
    adresse.username = rolle;
    adresse.password = passwort;
    adresse.searchParams.delete('user');
    adresse.searchParams.delete('password');
    if (decodeURIComponent(adresse.username) === rolle && decodeURIComponent(adresse.password) === passwort) {
      return adresse.toString();
    }
  }
  throw new InstallationsFehler(
    'Die Adresse der Datenbank nimmt Rolle und Passwort des Moduls nicht an. Der Rechner gehört darin vor den Namen der Datenbank, nicht in einen Parameter.',
  );
}

/** Eine Verbindung derselben Datenbank als andere Rolle. Der Aufrufer prüft, wer wirklich angemeldet ist. */
export function verbindenAlsErstellen(installerUrl: string): (rolle: string, passwort: string) => Promise<pg.Client> {
  return async (rolle, passwort) => {
    const client = new pg.Client({ connectionString: adresseAlsRolle(installerUrl, rolle, passwort), connectionTimeoutMillis: VERBINDEN_MS, application_name: 'cockpit-installer' });
    // Bricht die Verbindung ab, meldet es die laufende Abfrage; ohne Empfänger endete der Prozess.
    client.on('error', () => undefined);
    await client.connect();
    return client;
  };
}

/** Was der Rolle des Installers fehlt oder zu viel ist; leer, wenn sie passt. */
export async function installerRechtePruefen(pool: pg.Pool): Promise<string[]> {
  const ergebnis = await pool.query<{ version: number; superuser: boolean; rollen: boolean; anlegen: boolean }>(
    `SELECT pg_catalog.current_setting('server_version_num')::int / 10000 AS version, r.rolsuper AS superuser, r.rolcreaterole AS rollen,
            pg_catalog.has_database_privilege(pg_catalog.current_database(), 'CREATE') AS anlegen
       FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`,
  );
  const stand = ergebnis.rows[0];
  if (stand === undefined) {
    return ['Die Rolle des Installers ist nicht zu finden.'];
  }
  const gruende: string[] = [];
  if (stand.version < MINDESTVERSION) {
    gruende.push(`Der Installer braucht PostgreSQL ${String(MINDESTVERSION)} oder neuer, die Datenbank hat ${String(stand.version)}.`);
  }
  if (stand.superuser) {
    gruende.push('Die Rolle des Installers ist Superuser. Legen Sie mit „installer-sql“ eine eigene an.');
    return gruende;
  }
  if (!stand.rollen) {
    gruende.push('Der Rolle des Installers fehlt CREATEROLE (siehe „installer-sql“).');
  }
  if (!stand.anlegen) {
    gruende.push('Der Rolle des Installers fehlt CREATE auf der Datenbank (siehe „installer-sql“).');
  }
  return gruende;
}

/** Alle Anweisungen der Installer-Rolle laufen so: nur Namen aus `pg_catalog`, und keine wartet unbegrenzt auf eine Sperre. */
async function alsInstaller<T>(pool: pg.Pool, arbeit: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const ergebnis = await inTransaktion(pool, async (client) => {
    await client.query(`SET LOCAL search_path = pg_catalog, pg_temp; SET LOCAL lock_timeout = '2s'`);
    return { wert: await arbeit(client) };
  }).catch((fehler: unknown) => {
    // Auch mitten in einer Datei des Pakets: fällt die Verbindung des Installers aus, ist das nicht dessen Fehler.
    if (fehler instanceof InstallationsFehler || !istStoerung(fehler)) {
      throw fehler;
    }
    throw new VerbindungsStoerung(fehler instanceof Error ? fehler.message : 'unbekannter Fehler', { cause: fehler });
  });
  if (ergebnis === undefined) {
    throw new Error('Transaktion ohne Ergebnis');
  }
  return ergebnis.wert;
}

async function passwortSetzen(client: pg.PoolClient, rolle: string, passwort: string): Promise<void> {
  await client.query(`ALTER ROLE ${escapeIdentifier(rolle)} WITH LOGIN PASSWORD ${escapeLiteral(scramPruefwert(passwort))}`);
}

async function rolleVerwaltbar(client: pg.PoolClient, rolle: string): Promise<boolean | undefined> {
  const ergebnis = await client.query<{ verwaltbar: boolean }>(
    `SELECT pg_has_role(oid, 'MEMBER WITH ADMIN OPTION') AS verwaltbar FROM pg_roles WHERE rolname = $1`,
    [rolle],
  );
  return ergebnis.rows[0]?.verwaltbar;
}

function nichtVerwaltet(schema: string, was: string): InstallationsFehler {
  return new InstallationsFehler(`${was} Nur wenn das Schema schon zu diesem Modul gehört: als Superuser das SQL aus „installer-sql --schema ${schema}“ ausführen.`);
}

interface Zugang {
  readonly rolle: string;
  readonly passwort: string;
}

/** Setzt einer Rolle des Moduls ein neues Passwort und gibt es zurück. Es steht sonst nirgends. */
async function zugangSetzen(installer: pg.Pool, schema: string, rolle: string, vorher?: typeof einstellungenVerwerfen): Promise<Zugang> {
  const passwort = zufallsPasswort();
  await alsInstaller(installer, async (client) => {
    const verwaltbar = await rolleVerwaltbar(client, rolle);
    if (verwaltbar !== true) {
      throw nichtVerwaltet(schema, verwaltbar === undefined ? `Die Rolle „${rolle}“ gibt es nicht.` : `Die Rolle „${rolle}“ gehört nicht dem Installer.`);
    }
    await vorher?.(client, rolle);
    await passwortSetzen(client, rolle, passwort);
  });
  return { rolle, passwort };
}

export function agentPasswortSetzen(installer: pg.Pool, schema: string): Promise<Zugang> {
  return zugangSetzen(installer, schema, agentRolleZu(schema));
}

/**
 * Neuer Zugang für den Code eines Moduls; der bisherige gilt danach für keine neue Anmeldung mehr. Einstellungen, die sich die Rolle
 * selbst gab, gelten nicht weiter.
 */
export function codeZugangErneuern(installer: pg.Pool, schema: string): Promise<Zugang> {
  return zugangSetzen(installer, schema, codeRolleZu(schema), einstellungenVerwerfen);
}

/**
 * Was einer Rolle des Moduls zu viel ist: sie darf nichts Besonderes, gehört keiner Rolle an, legt außerhalb ihres Schemas nichts an und
 * kommt dort an keine Tabelle, View oder Folge, auch nicht über `PUBLIC`. Objekte einer Erweiterung zählen nicht, die sind oft für alle
 * lesbar (`pg_stat_statements`).
 */
async function zuVielAusserhalb(client: pg.PoolClient, rolle: string, schema: string): Promise<string[]> {
  const ergebnis = await client.query<{ besondere: boolean; mitglied: boolean; kern: boolean; oeffentlich: boolean; datenbank: boolean; anderswo: string | null }>(
    `SELECT r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls AS besondere,
            EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid) AS mitglied,
            EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname = 'cockpit' AND has_schema_privilege(r.oid, n.oid, 'USAGE, CREATE')) AS kern,
            EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname = 'public' AND has_schema_privilege(r.oid, n.oid, 'CREATE')) AS oeffentlich,
            has_database_privilege(r.oid, current_database(), 'CREATE') AS datenbank,
            (SELECT string_agg(f.name, ', ') FROM (
               SELECT n.nspname || '.*' AS name FROM pg_namespace n
                WHERE n.nspname NOT IN ($2, 'public', 'cockpit') AND n.nspname !~ '^pg_' AND has_schema_privilege(r.oid, n.oid, 'CREATE')
               UNION ALL
               SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname NOT IN ($2, 'information_schema') AND n.nspname !~ '^pg_' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
                  AND has_schema_privilege(r.oid, n.oid, 'USAGE')
                  AND CASE c.relkind WHEN 'S' THEN has_sequence_privilege(r.oid, c.oid, 'USAGE, SELECT, UPDATE')
                                     ELSE has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                                       OR has_any_column_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES') END
                  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
               LIMIT 3) f) AS anderswo
       FROM pg_roles r WHERE r.rolname = $1`,
    [rolle, schema],
  );
  const stand = ergebnis.rows[0];
  return [
    stand?.besondere === false ? undefined : 'sie hat besondere Rechte (etwa CREATEDB)',
    stand?.mitglied === true ? 'sie ist Mitglied einer anderen Rolle' : undefined,
    stand?.kern === true ? 'sie hat Rechte am Schema cockpit' : undefined,
    stand?.oeffentlich === true ? 'sie darf im Schema public anlegen (REVOKE CREATE ON SCHEMA public FROM PUBLIC)' : undefined,
    stand?.datenbank === true ? 'sie darf Schemata anlegen' : undefined,
    typeof stand?.anderswo === 'string' ? `sie kommt an andere Schemata (${stand.anderswo})` : undefined,
  ].filter((grund) => grund !== undefined);
}

/**
 * Was der Code-Rolle außerdem im eigenen Schema zu viel ist: ihr gehört nichts, sie legt nichts an und sie hängt keine Trigger an. Mit
 * `TRIGGER` allein bände sie eine Funktion aus `pg_temp` an eine Tabelle, und die liefe als die Rolle, die dort schreibt, auch als
 * `<schema>_modul`. Temporäre Objekte des laufenden Codes zählen nicht, ebenso wenig eines, das gerade verschwindet (ohne `identity`).
 */
async function zuVielImSchema(client: pg.PoolClient, rolle: string, schema: string): Promise<string[]> {
  const ergebnis = await client.query<{ anlegen: boolean; besitz: string | null; trigger: string | null }>(
    `SELECT EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname = $2 AND has_schema_privilege(r.oid, n.oid, 'CREATE')) AS anlegen,
            (SELECT string_agg(b.name, ', ') FROM (
               SELECT o.identity AS name FROM pg_shdepend d CROSS JOIN LATERAL pg_identify_object(d.classid, d.objid, 0) o
                WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid AND d.deptype = 'o'
                  AND d.dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
                  AND o.identity IS NOT NULL AND coalesce(o.schema, '') !~ '^pg_'
                ORDER BY 1 LIMIT 3) b) AS besitz,
            (SELECT string_agg(t.name, ', ') FROM (
               SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = $2 AND c.relkind IN ('r', 'p', 'v', 'f') AND has_table_privilege(r.oid, c.oid, 'TRIGGER')
                  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
                ORDER BY 1 LIMIT 3) t) AS trigger
       FROM pg_roles r WHERE r.rolname = $1`,
    [rolle, schema],
  );
  const stand = ergebnis.rows[0];
  return [
    stand?.anlegen === true ? `sie darf im Schema „${schema}“ anlegen` : undefined,
    typeof stand?.besitz === 'string' ? `ihr gehören Objekte (${stand.besitz})` : undefined,
    typeof stand?.trigger === 'string' ? `sie hat TRIGGER auf ${stand.trigger} (statt GRANT ALL die einzelnen Rechte vergeben)` : undefined,
  ].filter((grund) => grund !== undefined);
}

function zuVielPruefen(rolle: string, gruende: readonly string[]): void {
  if (gruende.length > 0) {
    throw new InstallationsFehler(`Die Rolle „${rolle}“ darf zu viel: ${gruende.join(', ')}.`);
  }
}

export class ModulRollen {
  readonly modulRolle: string;
  private readonly agentRolle: string;
  private readonly codeRolle: string;

  constructor(
    private readonly installer: pg.Pool,
    private readonly schema: string,
    private readonly leserRolle: string,
    private readonly mitAgent: boolean,
    private readonly mitCode: boolean,
  ) {
    this.modulRolle = modulRolleZu(schema);
    this.agentRolle = agentRolleZu(schema);
    this.codeRolle = codeRolleZu(schema);
  }

  /** Prüft, was schon da ist, und legt dann Rollen und Schema an: alles oder nichts. */
  async anlegen(): Promise<void> {
    await alsInstaller(this.installer, async (client) => {
      const bestand = await this.bestandPruefen(client);
      if (!bestand.modul) {
        await client.query(`CREATE ROLE ${escapeIdentifier(this.modulRolle)} NOLOGIN`);
      }
      if (this.mitAgent && !bestand.agent) {
        await client.query(`CREATE ROLE ${escapeIdentifier(this.agentRolle)} NOLOGIN`);
        await this.verbindenErlauben(client, this.agentRolle);
      }
      if (this.mitCode) {
        // Eine vorhandene Rolle bleibt, wie sie ist: der laufende Code meldet sich mit ihr an.
        if (!bestand.code) {
          await client.query(`CREATE ROLE ${escapeIdentifier(this.codeRolle)} NOLOGIN`);
        }
        await this.verbindenErlauben(client, this.codeRolle);
      }
      await this.verbindenErlauben(client, this.modulRolle);
      // Bevor fremder Code als diese Rolle läuft.
      zuVielPruefen(this.modulRolle, await zuVielAusserhalb(client, this.modulRolle, this.schema));
      await wechselErlauben(client, this.modulRolle);
      if (!bestand.schema) {
        await client.query(`CREATE SCHEMA ${escapeIdentifier(this.schema)} AUTHORIZATION ${escapeIdentifier(this.modulRolle)}`);
      }
    });
  }

  private async bestandPruefen(client: pg.PoolClient): Promise<{ modul: boolean; agent: boolean; code: boolean; schema: boolean }> {
    if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [this.schema])).rowCount !== 0) {
      throw new InstallationsFehler(`Das Schema „${this.schema}“ heißt wie eine Datenbankrolle. Das Modul braucht einen anderen Schemanamen.`);
    }
    if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [this.leserRolle])).rowCount === 0) {
      throw new InstallationsFehler(`Die Leserolle „${this.leserRolle}“ gibt es nicht. Führen Sie zuerst als Superuser das SQL aus „installer-sql“ aus.`);
    }
    const modul = await rolleVerwaltbar(client, this.modulRolle);
    const agent = await rolleVerwaltbar(client, this.agentRolle);
    // Ein Modul ohne `code` kümmert sich um keine Rolle dieses Namens.
    const code = this.mitCode ? await rolleVerwaltbar(client, this.codeRolle) : undefined;
    const fremd = [
      modul === false ? this.modulRolle : undefined,
      agent === false ? this.agentRolle : undefined,
      code === false ? this.codeRolle : undefined,
    ].find((rolle) => rolle !== undefined);
    if (fremd !== undefined) {
      throw nichtVerwaltet(this.schema, `Die Rolle „${fremd}“ gibt es schon, sie gehört nicht dem Installer.`);
    }
    const schema = await client.query<{ eigen: boolean; objekte: boolean }>(
      `SELECT pg_get_userbyid(n.nspowner) = $2 AS eigen,
              NOT EXISTS (
                SELECT 1 FROM (
                  SELECT 'pg_class'::regclass AS katalog, oid, relowner AS besitzer FROM pg_class WHERE relnamespace = n.oid AND relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
                  UNION ALL SELECT 'pg_proc'::regclass, oid, proowner FROM pg_proc WHERE pronamespace = n.oid
                  UNION ALL SELECT 'pg_type'::regclass, oid, typowner FROM pg_type WHERE typnamespace = n.oid AND typtype IN ('c', 'd', 'e', 'r')
                  UNION ALL SELECT 'pg_statistic_ext'::regclass, oid, stxowner FROM pg_statistic_ext WHERE stxnamespace = n.oid
                ) o WHERE pg_get_userbyid(o.besitzer) <> $2
                      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = o.katalog AND d.objid = o.oid AND d.deptype = 'e')
              ) AS objekte
         FROM pg_namespace n WHERE n.nspname = $1`,
      [this.schema, this.modulRolle],
    );
    const gefunden = schema.rows[0];
    if (gefunden !== undefined && !(gefunden.eigen && gefunden.objekte)) {
      throw nichtVerwaltet(this.schema, `Das Schema „${this.schema}“ gibt es schon, es gehört nicht ganz der Rolle „${this.modulRolle}“.`);
    }
    return { modul: modul !== undefined, agent: agent !== undefined, code: code !== undefined, schema: gefunden !== undefined };
  }

  /** Eine neue Rolle darf sich über `PUBLIC` verbinden; wer das entzogen hat, dessen Installer vergibt es einzeln. */
  private async verbindenErlauben(client: pg.PoolClient, rolle: string): Promise<void> {
    const stand = await client.query<{ datenbank: string; darf: boolean }>(`SELECT current_database() AS datenbank, has_database_privilege($1, current_database(), 'CONNECT') AS darf`, [rolle]);
    const zeile = stand.rows[0];
    if (zeile?.darf === false) {
      await client.query(`GRANT CONNECT ON DATABASE ${escapeIdentifier(zeile.datenbank)} TO ${escapeIdentifier(rolle)}`);
    }
  }

  /** Nach `sql/rechte.sql` und am Ende des Laufs: was die Code-Rolle inzwischen darf, vom Modul selbst oder über `PUBLIC`. */
  async codeRechtePruefen(): Promise<void> {
    if (!this.mitCode) {
      return;
    }
    await alsInstaller(this.installer, async (client) => {
      zuVielPruefen(this.codeRolle, [...(await zuVielAusserhalb(client, this.codeRolle, this.schema)), ...(await zuVielImSchema(client, this.codeRolle, this.schema))]);
    });
  }

  /**
   * Öffnet die Modulrolle für die nächste Anmeldung, mit neuem Passwort. Einstellungen, die das Modul seiner Rolle gab, gelten nicht
   * über eine Verbindung hinaus.
   */
  async oeffnen(): Promise<string> {
    const passwort = zufallsPasswort();
    await alsInstaller(this.installer, async (client) => {
      await einstellungenVerwerfen(client, this.modulRolle);
      await passwortSetzen(client, this.modulRolle, passwort);
    });
    return passwort;
  }

  sperren(): Promise<void> {
    return modulRolleSperren(this.installer, this.modulRolle);
  }
}

async function einstellungenVerwerfen(client: pg.PoolClient, modulRolle: string): Promise<void> {
  const rolle = escapeIdentifier(modulRolle);
  const datenbank = (await client.query<{ name: string }>('SELECT current_database() AS name')).rows[0]?.name ?? '';
  await client.query(`ALTER ROLE ${rolle} RESET ALL; ALTER ROLE ${rolle} IN DATABASE ${escapeIdentifier(datenbank)} RESET ALL;`);
}

/** Der Installer legt Modulrollen an und verwaltet sie; ihre Rechte bekommt er nur mit einem ausdrücklichen Wechsel. */
async function wechselErlauben(client: pg.PoolClient, modulRolle: string): Promise<void> {
  const darf = await client.query<{ setzen: boolean }>(`SELECT pg_has_role($1, 'SET') AS setzen`, [modulRolle]);
  if (darf.rows[0]?.setzen !== true) {
    await client.query(`GRANT ${escapeIdentifier(modulRolle)} TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`);
  }
}

/**
 * Sperrt jede Modulrolle, die dieser Installer verwaltet. Nach einem Absturz kann eine offen geblieben sein; deshalb ruft das der Dienst
 * beim Start auf und `modulInstallieren` vor allem anderen. Nur aufrufen, wenn kein anderer Lauf arbeitet: er verlöre seine Verbindung.
 */
export async function modulRollenSperren(installer: pg.Pool): Promise<void> {
  const rollen = await alsInstaller(installer, async (client) => {
    const ergebnis = await client.query<{ name: string }>(
      `SELECT rolname AS name FROM pg_roles WHERE rolname LIKE '%\\_modul' AND pg_has_role(oid, 'MEMBER WITH ADMIN OPTION') ORDER BY 1`,
    );
    for (const { name } of ergebnis.rows) {
      await wechselErlauben(client, name);
    }
    return ergebnis.rows;
  });
  const ergebnisse = await Promise.allSettled(rollen.map(({ name }) => modulRolleSperren(installer, name)));
  const gescheitert = ergebnisse.find((ergebnis) => ergebnis.status === 'rejected');
  if (gescheitert !== undefined) {
    throw gescheitert.reason;
  }
}

/** Der Code des Moduls ist weg: keine Anmeldung mehr. Eine Rolle, die es nicht gibt oder die nicht dem Installer gehört, bleibt, wie sie ist. */
export async function codeRolleSperren(installer: pg.Pool, codeRolle: string): Promise<void> {
  const verwaltbar = await alsInstaller(installer, async (client) => {
    const eigene = (await rolleVerwaltbar(client, codeRolle)) === true;
    if (eigene) {
      await wechselErlauben(client, codeRolle);
    }
    return eigene;
  });
  if (verwaltbar) {
    await modulRolleSperren(installer, codeRolle);
  }
}

/**
 * Schließt eine Modulrolle: keine Anmeldung, kein Passwort (auch kein selbst gesetztes), keine offene Sitzung. Beendet wird zuerst, denn
 * eine laufende Migration kann die Zeile der Rolle sperren; wer dazwischen noch hineinkam, endet im nächsten Durchgang.
 */
async function modulRolleSperren(installer: pg.Pool, modulRolle: string): Promise<void> {
  const frist = Date.now() + SPERREN_MS;
  let gesperrt = false;
  let zuletzt: unknown;
  while (Date.now() < frist) {
    const offen = await sitzungenBeenden(installer, modulRolle);
    if (gesperrt && offen === 0) {
      return;
    }
    if (!gesperrt) {
      try {
        await alsInstaller(installer, async (client) => {
          await einstellungenVerwerfen(client, modulRolle);
          await client.query(`ALTER ROLE ${escapeIdentifier(modulRolle)} WITH NOLOGIN PASSWORD NULL`);
        });
        gesperrt = true;
      } catch (fehler) {
        if (!NOCHMAL.includes((fehler as { code?: string }).code)) {
          throw fehler;
        }
        zuletzt = fehler;
      }
    }
    await warten(50);
  }
  throw new InstallationsFehler(`Die Rolle „${modulRolle}“ ließ sich nicht sperren oder hat noch offene Sitzungen.`, { cause: zuletzt });
}

/** Beenden darf nur, wer die Rechte der Rolle hat; der Wechsel gilt nur für diese Transaktion, Code des Moduls läuft darin nicht. */
async function sitzungenBeenden(installer: pg.Pool, modulRolle: string): Promise<number> {
  return alsInstaller(installer, async (client) => {
    await client.query(`SET LOCAL ROLE ${escapeIdentifier(modulRolle)}`);
    const ergebnis = await client.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1', [modulRolle]);
    return ergebnis.rowCount ?? 0;
  });
}
