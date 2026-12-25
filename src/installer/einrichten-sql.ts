/**
 * Das SQL, mit dem der Betreuer die Rollen des Installers als Superuser anlegt (COPI-261, Kommando `installer-sql`). Hier entsteht nur Text,
 * ausgeführt wird nichts. Wiederholbar, in einer Transaktion; die Passwörter kommen als psql-Variablen hinein.
 *
 * Je Schema aus `--schema` geht ein bestehendes Fachschema samt Inhalt an `<schema>_modul`: was einem Superuser gehört, kann der Installer
 * nicht selbst übernehmen. Views und Funktionen mit `SECURITY DEFINER`, die mit den Rechten ihres Eigentümers außerhalb des Schemas lesen
 * können, scheiterten danach still; das Skript bricht vorher ab und nennt sie. Vergebene Rechte bleiben, und ein bisheriger Eigentümer ohne Superuser behält den Zugriff auf seine Objekte.
 */
import pg from 'pg';
import { agentRolleZu, codeRolleZu, INSTALLER_ROLLE, LESER_ROLLE, modulRolleZu } from './rollen.js';

const { escapeIdentifier, escapeLiteral } = pg;

export interface EinrichtenWunsch {
  readonly installer: string;
  readonly leser: string;
  readonly schemata: readonly string[];
}

const ROLLENNAME = /^[a-z_][a-z0-9_]{0,62}$/;

function rolleAus(adresse: string | undefined, variable: string, standard: string): { readonly name: string } | { readonly fehler: string } {
  if (adresse === undefined || adresse === '') {
    return { name: standard };
  }
  const name = URL.canParse(adresse) ? new URL(adresse).username : '';
  return ROLLENNAME.test(name)
    ? { name }
    : { fehler: `${variable} nennt keine brauchbare Rolle: erwartet postgres://<rolle>:<passwort>@…, die Rolle aus Kleinbuchstaben, Ziffern und „_“.` };
}

/** Die Rollennamen aus `COCKPIT_INSTALLER_URL` und `COCKPIT_LESER_URL`; ohne sie die üblichen. */
export function rollenAusAdressen(installerUrl: string | undefined, leserUrl: string | undefined): Pick<EinrichtenWunsch, 'installer' | 'leser'> | { readonly fehler: string } {
  const installer = rolleAus(installerUrl, 'COCKPIT_INSTALLER_URL', INSTALLER_ROLLE);
  const leser = rolleAus(leserUrl, 'COCKPIT_LESER_URL', LESER_ROLLE);
  if ('fehler' in installer) {
    return installer;
  }
  if ('fehler' in leser) {
    return leser;
  }
  return installer.name === leser.name ? { fehler: 'COCKPIT_INSTALLER_URL und COCKPIT_LESER_URL nennen dieselbe Rolle.' } : { installer: installer.name, leser: leser.name };
}

function kopf(wunsch: EinrichtenWunsch): string {
  return `-- Rollen für den Installer des Cockpits. Als Superuser in der Datenbank des Cockpits ausführen (PostgreSQL 16 oder neuer).
--
-- Die Passwörter kommen aus zwei psql-Variablen und stehen nicht in dieser Datei. Nehmen Sie zwei verschiedene, nur aus Buchstaben und
-- Ziffern, denn sie stehen später in einer Adresse; etwa zweimal: openssl rand -hex 24
-- Dann in psql, angemeldet als Superuser in der Datenbank des Cockpits:
--
--   \\set ON_ERROR_STOP on
--   \\prompt 'Passwort für ${wunsch.installer}: ' installer_passwort
--   \\prompt 'Passwort für ${wunsch.leser}: ' leser_passwort
--   \\i installer.sql
--
-- Danach in die .env der Instanz:
--   COCKPIT_INSTALLER_URL=postgres://${wunsch.installer}:<passwort>@<host>:5432/<datenbank>
--   COCKPIT_LESER_URL=postgres://${wunsch.leser}:<passwort>@<host>:5432/<datenbank>
--
-- Wiederholen ist erlaubt: Vorhandenes bleibt, die Passwörter werden auf die eingegebenen gesetzt.`;
}

function rollenSql({ installer, leser }: EinrichtenWunsch): string {
  const [i, l] = [escapeIdentifier(installer), escapeIdentifier(leser)];
  return `DO $installer$
DECLARE
    rolle text;
BEGIN
    IF current_setting('server_version_num')::int < 160000 THEN
        RAISE EXCEPTION 'Der Installer braucht PostgreSQL 16 oder neuer.';
    END IF;
    FOREACH rolle IN ARRAY ARRAY[${escapeLiteral(installer)}, ${escapeLiteral(leser)}] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = rolle AND rolsuper) THEN
            RAISE EXCEPTION 'Die Rolle % ist Superuser. Nehmen Sie eine eigene Rolle.', rolle;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cockpit' AND pg_get_userbyid(nspowner) = rolle) THEN
            RAISE EXCEPTION 'Die Rolle % ist die des Cockpits. Nehmen Sie eine eigene Rolle.', rolle;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = rolle) THEN
            EXECUTE format('CREATE ROLE %I', rolle);
        END IF;
    END LOOP;
    EXECUTE format('GRANT CREATE ON DATABASE %I TO %I', current_database(), ${escapeLiteral(installer)});
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I WITH GRANT OPTION', current_database(), ${escapeLiteral(installer)});
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), ${escapeLiteral(leser)});
END;
$installer$;

ALTER ROLE ${i} WITH LOGIN CREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD :'installer_passwort';
ALTER ROLE ${l} WITH LOGIN NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD :'leser_passwort';`;
}

function schemaSql(schema: string, installer: string): string {
  return `-- Schema ${schema}: Eigentümer wird ${modulRolleZu(schema)}.
DO $installer$
DECLARE
    ziel      constant text := ${escapeLiteral(schema)};
    modul     constant text := ${escapeLiteral(modulRolleZu(schema))};
    weitere   text;
    installer constant text := ${escapeLiteral(installer)};
    gefunden  text;
    o         record;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = ziel) THEN
        RAISE EXCEPTION 'Das Schema % gibt es nicht.', ziel;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ziel) THEN
        RAISE EXCEPTION 'Das Schema % heißt wie eine Datenbankrolle: Seine Funktionen liefen in deren Sitzungen. Benennen Sie eins von beiden um.', ziel;
    END IF;

    -- Views, Regeln und SECURITY-DEFINER-Funktionen laufen mit den Rechten ihres Eigentümers; ${modulRolleZu(schema)} darf nur in dieses Schema.
    SELECT string_agg(f.name, ', ' ORDER BY f.name) INTO gefunden FROM (
        SELECT DISTINCT c.oid::regclass::text AS name
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_rewrite w ON w.ev_class = c.oid
          JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = w.oid AND d.refclassid = 'pg_class'::regclass
          JOIN pg_class b ON b.oid = d.refobjid JOIN pg_namespace bn ON bn.oid = b.relnamespace
         WHERE n.nspname = ziel AND pg_get_userbyid(c.relowner) <> modul AND bn.nspname NOT IN (ziel, 'pg_catalog', 'information_schema')
           AND NOT coalesce((SELECT option_value::boolean FROM pg_options_to_table(c.reloptions) WHERE option_name = 'security_invoker'), false)
           AND NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.classid = 'pg_class'::regclass AND e.objid = c.oid AND e.deptype = 'e')
        UNION ALL
        SELECT p.oid::regprocedure::text
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = ziel AND p.prosecdef AND pg_get_userbyid(p.proowner) <> modul
           AND NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.classid = 'pg_proc'::regclass AND e.objid = p.oid AND e.deptype = 'e')
    ) f;
    IF gefunden IS NOT NULL THEN
        RAISE EXCEPTION 'Schema % nicht übergeben: % laufen mit den Rechten ihres Eigentümers und können außerhalb des Schemas lesen, die Rolle % darf das nicht.', ziel, gefunden, modul
            USING HINT = 'Views entfernen oder auf dieses Schema beschränken, Funktionen entfernen oder auf SECURITY INVOKER umstellen, dann wiederholen.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = modul) THEN
        EXECUTE format('CREATE ROLE %I NOLOGIN', modul);
    END IF;
    EXECUTE format('GRANT %I TO %I WITH ADMIN TRUE, INHERIT FALSE, SET TRUE', modul, installer);
    FOREACH weitere IN ARRAY ARRAY[${[agentRolleZu(schema), codeRolleZu(schema)].map((rolle) => escapeLiteral(rolle)).join(', ')}] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = weitere) THEN
            EXECUTE format('GRANT %I TO %I WITH ADMIN TRUE, INHERIT FALSE, SET FALSE', weitere, installer);
        END IF;
    END LOOP;

    FOR o IN
        SELECT r.rolname AS alt, r.rolsuper FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner WHERE n.nspname = ziel AND r.rolname <> modul
    LOOP
        EXECUTE format('ALTER SCHEMA %I OWNER TO %I', ziel, modul);
        IF NOT o.rolsuper THEN
            EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', ziel, o.alt);
        END IF;
    END LOOP;

    -- Tabellen, Views und Folgen; eine Folge, die zu einer Spalte gehört, wechselt mit ihrer Tabelle, deshalb kommen Folgen zuletzt.
    FOR o IN
        SELECT c.oid::regclass::text AS name, r.rolname AS alt, r.rolsuper,
               CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE' WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END AS art,
               c.relkind = 'S' AS folge,
               EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')) AS gebunden
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles r ON r.oid = c.relowner
         WHERE n.nspname = ziel AND r.rolname <> modul AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
           AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
         ORDER BY c.relkind = 'S', c.oid
    LOOP
        IF NOT (o.folge AND o.gebunden) THEN
            EXECUTE format('ALTER %s %s OWNER TO %I', o.art, o.name, modul);
        END IF;
        IF NOT o.rolsuper THEN
            EXECUTE format('GRANT ALL ON %s %s TO %I', CASE WHEN o.folge THEN 'SEQUENCE' ELSE 'TABLE' END, o.name, o.alt);
        END IF;
    END LOOP;

    FOR o IN
        SELECT p.oid::regprocedure::text AS name, r.rolname AS alt, r.rolsuper
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles r ON r.oid = p.proowner
         WHERE n.nspname = ziel AND r.rolname <> modul
           AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    LOOP
        EXECUTE format('ALTER ROUTINE %s OWNER TO %I', o.name, modul);
        IF NOT o.rolsuper THEN
            EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO %I', o.name, o.alt);
        END IF;
    END LOOP;

    -- Erweiterte Statistiken wechseln nicht mit ihrer Tabelle.
    FOR o IN
        SELECT format('%I.%I', n.nspname, x.stxname) AS name
          FROM pg_statistic_ext x JOIN pg_namespace n ON n.oid = x.stxnamespace WHERE n.nspname = ziel AND pg_get_userbyid(x.stxowner) <> modul
    LOOP
        EXECUTE format('ALTER STATISTICS %s OWNER TO %I', o.name, modul);
    END LOOP;

    -- Eigene Typen; die einer Tabelle und die Arrays wechseln mit.
    FOR o IN
        SELECT format('%I.%I', n.nspname, t.typname) AS name, r.rolname AS alt, r.rolsuper
          FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace JOIN pg_roles r ON r.oid = t.typowner
         WHERE n.nspname = ziel AND r.rolname <> modul
           AND (t.typtype IN ('d', 'e', 'r') OR (t.typtype = 'c' AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c')))
           AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
    LOOP
        EXECUTE format('ALTER TYPE %s OWNER TO %I', o.name, modul);
        IF NOT o.rolsuper THEN
            EXECUTE format('GRANT USAGE ON TYPE %s TO %I', o.name, o.alt);
        END IF;
    END LOOP;
END;
$installer$;`;
}

export function einrichtenSql(wunsch: EinrichtenWunsch): string {
  return [
    kopf(wunsch),
    `BEGIN;
-- Nur Namen aus dem Systemkatalog; die Passwörter nicht im Log des Servers.
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL log_statement = 'none';
SET LOCAL log_min_duration_statement = -1;
SET LOCAL log_min_error_statement = 'panic';`,
    rollenSql(wunsch),
    ...wunsch.schemata.map((schema) => schemaSql(schema, wunsch.installer)),
    'COMMIT;',
  ].join('\n\n');
}
