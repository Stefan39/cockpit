/**
 * Die Datenbankrollen eines installierten Moduls (COPI-261), verwaltet mit der Rolle des Installers (`CREATEROLE`, kein Superuser):
 *
 *   - `<schema>_modul` besitzt das Schema. Ihr SQL ist fremder Code und läuft nur auf einer Verbindung, die sich als diese Rolle
 *     **angemeldet** hat; aus `SET ROLE` käme es mit `RESET ROLE` wieder heraus. Anmelden kann sie sich nur während eines Laufs.
 *   - `<schema>_agent` gibt es, wenn das Manifest einen Agenten mit `datenbank: true` nennt; anmelden kann er sich erst nach `agent-zugang`.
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

export function modulRolleZu(schema: string): string {
  return `${schema}_modul`;
}

export function agentRolleZu(schema: string): string {
  return `${schema}_agent`;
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

/** Eine Verbindung derselben Datenbank als andere Rolle. Der Aufrufer prüft, wer wirklich angemeldet ist. */
export function verbindenAlsErstellen(installerUrl: string): (rolle: string, passwort: string) => Promise<pg.Client> {
  return async (rolle, passwort) => {
    const adresse = new URL(installerUrl);
    adresse.username = rolle;
    adresse.password = passwort;
    const client = new pg.Client({ connectionString: adresse.toString(), connectionTimeoutMillis: VERBINDEN_MS, application_name: 'cockpit-installer' });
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
  return new InstallationsFehler(`${was} Führen Sie zuerst als Superuser das SQL aus „installer-sql --schema ${schema}“ aus.`);
}

/** Setzt der Agentenrolle eines Moduls ein neues Passwort und gibt es zurück. Es steht sonst nirgends. */
export async function agentPasswortSetzen(installer: pg.Pool, schema: string): Promise<{ readonly rolle: string; readonly passwort: string }> {
  const rolle = agentRolleZu(schema);
  const passwort = zufallsPasswort();
  await alsInstaller(installer, async (client) => {
    const verwaltbar = await rolleVerwaltbar(client, rolle);
    if (verwaltbar !== true) {
      throw nichtVerwaltet(schema, verwaltbar === undefined ? `Die Rolle „${rolle}“ gibt es nicht.` : `Die Rolle „${rolle}“ gehört nicht dem Installer.`);
    }
    await passwortSetzen(client, rolle, passwort);
  });
  return { rolle, passwort };
}

export class ModulRollen {
  readonly modulRolle: string;
  private readonly agentRolle: string;

  constructor(
    private readonly installer: pg.Pool,
    private readonly schema: string,
    private readonly leserRolle: string,
    private readonly mitAgent: boolean,
  ) {
    this.modulRolle = modulRolleZu(schema);
    this.agentRolle = agentRolleZu(schema);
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
      await this.verbindenErlauben(client, this.modulRolle);
      await this.rechtePruefen(client);
      const darf = await client.query<{ setzen: boolean }>(`SELECT pg_has_role($1, 'SET') AS setzen`, [this.modulRolle]);
      if (darf.rows[0]?.setzen !== true) {
        await client.query(`GRANT ${escapeIdentifier(this.modulRolle)} TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`);
      }
      if (!bestand.schema) {
        await client.query(`CREATE SCHEMA ${escapeIdentifier(this.schema)} AUTHORIZATION ${escapeIdentifier(this.modulRolle)}`);
      }
    });
  }

  private async bestandPruefen(client: pg.PoolClient): Promise<{ modul: boolean; agent: boolean; schema: boolean }> {
    if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [this.leserRolle])).rowCount === 0) {
      throw new InstallationsFehler(`Die Leserolle „${this.leserRolle}“ gibt es nicht. Führen Sie zuerst als Superuser das SQL aus „installer-sql“ aus.`);
    }
    const modul = await rolleVerwaltbar(client, this.modulRolle);
    const agent = await rolleVerwaltbar(client, this.agentRolle);
    const fremd = [modul === false ? this.modulRolle : undefined, agent === false ? this.agentRolle : undefined].find((rolle) => rolle !== undefined);
    if (fremd !== undefined) {
      throw nichtVerwaltet(this.schema, `Die Rolle „${fremd}“ gibt es schon, sie gehört nicht dem Installer.`);
    }
    const schema = await client.query<{ eigen: boolean; objekte: boolean }>(
      `SELECT pg_get_userbyid(n.nspowner) = $2 AS eigen,
              NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = n.oid AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND pg_get_userbyid(c.relowner) <> $2) AS objekte
         FROM pg_namespace n WHERE n.nspname = $1`,
      [this.schema, this.modulRolle],
    );
    const gefunden = schema.rows[0];
    if (gefunden !== undefined && !(gefunden.eigen && gefunden.objekte)) {
      throw nichtVerwaltet(this.schema, `Das Schema „${this.schema}“ gibt es schon, es gehört nicht ganz der Rolle „${this.modulRolle}“.`);
    }
    return { modul: modul !== undefined, agent: agent !== undefined, schema: gefunden !== undefined };
  }

  /** Eine neue Rolle darf sich über `PUBLIC` verbinden; wer das entzogen hat, dessen Installer vergibt es einzeln. */
  private async verbindenErlauben(client: pg.PoolClient, rolle: string): Promise<void> {
    const stand = await client.query<{ datenbank: string; darf: boolean }>(`SELECT current_database() AS datenbank, has_database_privilege($1, current_database(), 'CONNECT') AS darf`, [rolle]);
    const zeile = stand.rows[0];
    if (zeile?.darf === false) {
      await client.query(`GRANT CONNECT ON DATABASE ${escapeIdentifier(zeile.datenbank)} TO ${escapeIdentifier(rolle)}`);
    }
  }

  /** Bevor fremder Code als diese Rolle läuft: sie darf nichts, was über ihr Schema hinausgeht. */
  private async rechtePruefen(client: pg.PoolClient): Promise<void> {
    const ergebnis = await client.query<{ besondere: boolean; mitglied: boolean; kern: boolean; oeffentlich: boolean; datenbank: boolean }>(
      `SELECT r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls AS besondere,
              EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid) AS mitglied,
              EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname = 'cockpit' AND has_schema_privilege(r.oid, n.oid, 'USAGE, CREATE')) AS kern,
              EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname = 'public' AND has_schema_privilege(r.oid, n.oid, 'CREATE')) AS oeffentlich,
              has_database_privilege(r.oid, current_database(), 'CREATE') AS datenbank
         FROM pg_roles r WHERE r.rolname = $1`,
      [this.modulRolle],
    );
    const stand = ergebnis.rows[0];
    const zuViel = [
      stand?.besondere === false ? undefined : 'sie hat besondere Rechte (etwa CREATEDB)',
      stand?.mitglied === true ? 'sie ist Mitglied einer anderen Rolle' : undefined,
      stand?.kern === true ? 'sie hat Rechte am Schema cockpit' : undefined,
      stand?.oeffentlich === true ? 'sie darf im Schema public anlegen (REVOKE CREATE ON SCHEMA public FROM PUBLIC)' : undefined,
      stand?.datenbank === true ? 'sie darf Schemata anlegen' : undefined,
    ].filter((grund) => grund !== undefined);
    if (zuViel.length > 0) {
      throw new InstallationsFehler(`Die Rolle „${this.modulRolle}“ darf zu viel: ${zuViel.join(', ')}.`);
    }
  }

  /**
   * Öffnet die Modulrolle für die nächste Anmeldung, mit neuem Passwort. Einstellungen, die das Modul seiner Rolle gab, gelten nicht
   * über eine Verbindung hinaus.
   */
  async oeffnen(): Promise<string> {
    const passwort = zufallsPasswort();
    await alsInstaller(this.installer, async (client) => {
      await this.einstellungenVerwerfen(client);
      await passwortSetzen(client, this.modulRolle, passwort);
    });
    return passwort;
  }

  private async einstellungenVerwerfen(client: pg.PoolClient): Promise<void> {
    const rolle = escapeIdentifier(this.modulRolle);
    const datenbank = (await client.query<{ name: string }>('SELECT current_database() AS name')).rows[0]?.name ?? '';
    await client.query(`ALTER ROLE ${rolle} RESET ALL; ALTER ROLE ${rolle} IN DATABASE ${escapeIdentifier(datenbank)} RESET ALL;`);
  }

  /**
   * Schließt die Modulrolle: keine Anmeldung, kein Passwort (auch kein selbst gesetztes), keine offene Sitzung. Beendet wird zuerst, denn
   * eine laufende Migration kann die Zeile der Rolle sperren; wer dazwischen noch hineinkam, endet im nächsten Durchgang.
   */
  async sperren(): Promise<void> {
    const frist = Date.now() + SPERREN_MS;
    let gesperrt = false;
    let zuletzt: unknown;
    while (Date.now() < frist) {
      const offen = await this.sitzungenBeenden();
      if (gesperrt && offen === 0) {
        return;
      }
      if (!gesperrt) {
        try {
          await alsInstaller(this.installer, async (client) => {
            await this.einstellungenVerwerfen(client);
            await client.query(`ALTER ROLE ${escapeIdentifier(this.modulRolle)} WITH NOLOGIN PASSWORD NULL`);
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
    throw new InstallationsFehler(`Die Rolle „${this.modulRolle}“ ließ sich nicht sperren oder hat noch offene Sitzungen.`, { cause: zuletzt });
  }

  /** Beenden darf nur, wer die Rechte der Rolle hat; der Wechsel gilt nur für diese Transaktion, Code des Moduls läuft darin nicht. */
  private async sitzungenBeenden(): Promise<number> {
    return alsInstaller(this.installer, async (client) => {
      await client.query(`SET LOCAL ROLE ${escapeIdentifier(this.modulRolle)}`);
      const ergebnis = await client.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1', [this.modulRolle]);
      return ergebnis.rowCount ?? 0;
    });
  }
}
