/**
 * Aus welchem Paket die Views eines Moduls stammen (COPI-261): die Inhaltssumme am Ende ihres Kommentars in der Datenbank. Der Vermerk
 * entsteht in derselben Transaktion wie die Views und sagt deshalb auch einem späteren Lauf, welche wirklich gelten.
 */
import type { Abfrager } from '../auth/protokoll.js';

const VERMERK = 'cockpit-paket: ';

/** Der Kommentar einer View mit dem Vermerk; was das Paket selbst hineinschrieb, bleibt davor stehen. */
export function mitVermerk(kommentar: string | null, inhaltSumme: string): string {
  return `${kommentar === null ? '' : `${kommentar}\n`}${VERMERK}${inhaltSumme}`;
}

/** Ob im Schema des aktiven Moduls Views eines anderen Pakets gelten als des eingetragenen. Views ohne Vermerk sind älter als er und zählen nicht. */
export async function fremdeViewsGelten(kern: Abfrager, kennung: string): Promise<boolean> {
  const ergebnis = await kern.query(
    `SELECT 1 FROM cockpit.modul a
       JOIN pg_catalog.pg_namespace n ON n.nspname = coalesce(a.view_schema, a.block->'fach'->>'schema')
       JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relkind = 'v' AND pg_catalog.starts_with(c.relname, 'v_modul_')
      WHERE a.kennung = $1 AND a.aktiv
        AND substring(pg_catalog.obj_description(c.oid, 'pg_class') FROM $2) <> coalesce(a.inhalt_summe, '') LIMIT 1`,
    [kennung, `${VERMERK}([0-9a-f]{64})$`],
  );
  return ergebnis.rows.length > 0;
}
