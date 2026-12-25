/**
 * Die Lizenzdatei (COPI-261, G7, H10): `lizenz.yaml` im Repo `lizenzen/<kunde>` der privaten Quelle. Nur der Installer liest sie,
 * beim Start, alle sechs Stunden und auf „Jetzt prüfen“, auch wenn er wegen einer neueren Datenbank sonst ruht.
 *
 *   * Gespeichert wird in `cockpit.modul_lizenz` (Migration 0089). `gelesen_am` rückt nur vor, wenn die Datei gelesen und gültig ist
 *     und das Modul nennt. Jede Störung lässt den Stand stehen: ein 401, 403, 404 oder Netzfehler ist nie ein Lizenzende.
 *   * `<kunde>` benennt einen Kunden. Er steht nur in der Adresse, nie im Log, in einer Meldung oder in der Datenbank.
 */
import { parse } from 'yaml';
import type pg from 'pg';
import { z } from 'zod';
import { inTransaktion } from '../datenbank/transaktion.js';
import { KURZE_VERSUCHE, LESEN_TAKT_MS, lizenzStand, ruhtText, UHR_TOLERANZ_MS, WIEDERHOLEN_LANG_MS, WIEDERHOLEN_MS, type LizenzArt } from '../module/lizenz.js';
import { privateGegenstelle, type PrivaterZugang } from './forgejo.js';
import type { Log } from './lauf.js';
import { abgelehnt, dateiHolen, PaketFehler, type Gegenstelle } from './netz.js';

const DATEI_HOECHSTENS = 64 * 1024;
const ZEIT_MS = 20_000;
/** So lange ruht das Lesen, wenn die Datenbank es nicht annimmt. */
const PAUSE_MS = 5 * 60_000;
const FEHLVERSUCHE = 'lizenz-fehlversuche';
const SCHRITT = 'lizenz';

const UNGUELTIG = 'Die Lizenzdatei ist ungültig.';
export const KEINE_LIZENZ = 'Für dieses Modul steht keine Lizenz in Ihrer Lizenzdatei.';

export interface LizenzEintrag {
  readonly art: LizenzArt;
  /** Der letzte bezahlte Tag, `JJJJ-MM-TT`. */
  readonly bis: string | undefined;
}

const EINTRAG = z.strictObject({ art: z.enum(['kauf', 'miete']), bis: z.iso.date().optional() }).refine((eintrag) => eintrag.art === 'miete' || eintrag.bis === undefined);
const DATEI = z.strictObject({ module: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/), EINTRAG) });

/** Wirft, ohne etwas aus der Datei zu nennen. */
export function lizenzDateiLesen(text: string): ReadonlyMap<string, LizenzEintrag> {
  let roh: unknown;
  try {
    roh = parse(text);
  } catch {
    throw abgelehnt(UNGUELTIG);
  }
  const gelesen = DATEI.safeParse(roh);
  if (!gelesen.success) {
    throw abgelehnt(UNGUELTIG);
  }
  return new Map(Object.entries(gelesen.data.module).map(([kennung, { art, bis }]) => [kennung, { art, bis }]));
}

/** Wie für Pakete, aber mit eigenem Satz, wenn die Datei nicht zu sehen ist. */
function gegenstelle(zugang: PrivaterZugang): Gegenstelle {
  const basis = privateGegenstelle(zugang);
  return {
    ...basis,
    fehler: (antwort) =>
      [401, 403, 404].includes(antwort.status)
        ? abgelehnt(`Die Lizenzdatei ist mit diesem Lizenzschlüssel nicht erreichbar (Status ${String(antwort.status)}). Prüfen Sie Schlüssel und Quelle.`)
        : basis.fehler(antwort),
  };
}

async function dateiEintraege(zugang: PrivaterZugang, holen: typeof fetch): Promise<ReadonlyMap<string, LizenzEintrag>> {
  const kunde = zugang.schluessel.slice(0, zugang.schluessel.indexOf(':'));
  const netz = { holen, signal: AbortSignal.timeout(ZEIT_MS) };
  const adresse = `https://${zugang.host}/api/v1/repos/lizenzen/${kunde}/raw/lizenz.yaml`;
  return lizenzDateiLesen((await dateiHolen(netz, gegenstelle(zugang), adresse, DATEI_HOECHSTENS, 'Die Lizenzdatei ist zu groß.')).toString('utf8'));
}

async function speichern(kern: pg.Pool, eintraege: ReadonlyMap<string, LizenzEintrag>): Promise<void> {
  await inTransaktion(kern, async (client) => {
    for (const [kennung, { art, bis }] of eintraege) {
      await client.query(
        `INSERT INTO cockpit.modul_lizenz (modul_kennung, art, bis, gelesen_am) VALUES ($1, $2, $3, clock_timestamp())
         ON CONFLICT (modul_kennung) DO UPDATE SET art = EXCLUDED.art, bis = EXCLUDED.bis, gelesen_am = EXCLUDED.gelesen_am`,
        [kennung, art, bis ?? null],
      );
    }
    await client.query('UPDATE cockpit.lizenz_pruefung SET gelesen_am = clock_timestamp(), genannt = $1, fehler = NULL', [[...eintraege.keys()]]);
    return true;
  });
}

/** Liest die Datei und hält das Ergebnis fest; eine Störung wird vermerkt und geworfen (`PaketFehler`). */
export async function lizenzLesen(kern: pg.Pool, zugang: PrivaterZugang, holen: typeof fetch): Promise<ReadonlyMap<string, LizenzEintrag>> {
  // Vor der Anfrage: ein „Jetzt prüfen“, das währenddessen kommt, gilt als noch offen.
  await kern.query('INSERT INTO cockpit.lizenz_pruefung (versucht_am) VALUES (clock_timestamp()) ON CONFLICT (id) DO UPDATE SET versucht_am = EXCLUDED.versucht_am');
  let eintraege: ReadonlyMap<string, LizenzEintrag>;
  try {
    eintraege = await dateiEintraege(zugang, holen);
  } catch (fehler) {
    if (fehler instanceof PaketFehler) {
      await kern.query('UPDATE cockpit.lizenz_pruefung SET fehler = $1', [fehler.message]);
    }
    throw fehler;
  }
  await speichern(kern, eintraege);
  return eintraege;
}

interface Abhaengigkeiten {
  readonly zugaenge: { readonly kern: pg.Pool };
  readonly holen: typeof fetch;
  readonly zugang?: PrivaterZugang | undefined;
  readonly log: Log;
  /** Beginnt leer: ohne Eintrag wird beim Start gelesen. */
  readonly pausen: Map<string, number>;
}

/**
 * Dran ist es nach 6 Stunden, auf „Jetzt prüfen“ und, solange der letzte Erfolg älter ist, schon nach `wiederholenMs`. Ein
 * Zeitpunkt in der Zukunft (die Uhr ging vor) hält nichts an: `versucht_am` gilt dann als fällig und `gelesen_am` als alt. Ein
 * `angefordert_am` zählt ohne Toleranz erst, wenn seine Zeit erreicht ist: sonst löste es bis dahin bei jedem Takt aus.
 */
async function faellig(kern: pg.Pool, wiederholenMs: number): Promise<boolean> {
  const ergebnis = await kern.query<{ faellig: boolean }>(
    `SELECT versucht_am IS NULL OR versucht_am > now() + $3 * interval '1 millisecond'
         OR coalesce(angefordert_am > versucht_am AND angefordert_am <= now(), false)
         OR versucht_am <= now() - interval '1 millisecond' *
              CASE WHEN gelesen_am BETWEEN now() - $1 * interval '1 millisecond' AND now() + $3 * interval '1 millisecond' THEN $1::bigint ELSE $2::bigint END AS faellig
       FROM cockpit.lizenz_pruefung`,
    [LESEN_TAKT_MS, wiederholenMs, UHR_TOLERANZ_MS],
  );
  return ergebnis.rows[0]?.faellig ?? true;
}

/** Liest, wenn es dran ist. Ohne private Quelle geschieht nichts. */
export async function lizenzSchritt({ zugaenge: { kern }, holen, zugang, log, pausen }: Abhaengigkeiten, jetzt: Date): Promise<void> {
  const pause = (pausen.get(SCHRITT) ?? 0) - jetzt.getTime();
  // Eine Pause, die länger wäre als jede gesetzte, stammt von einer Uhr, die vorging: sie zählt nicht.
  if (zugang === undefined || (pause > 0 && pause <= PAUSE_MS)) {
    return;
  }
  const fehlversuche = pausen.get(FEHLVERSUCHE) ?? 0;
  try {
    if (pausen.has(SCHRITT) && !(await faellig(kern, fehlversuche < KURZE_VERSUCHE ? WIEDERHOLEN_MS : WIEDERHOLEN_LANG_MS))) {
      return;
    }
    pausen.set(SCHRITT, 0);
    await lizenzLesen(kern, zugang, holen);
    pausen.set(FEHLVERSUCHE, 0);
  } catch (fehler) {
    if (!(fehler instanceof PaketFehler)) {
      pausen.set(SCHRITT, jetzt.getTime() + PAUSE_MS);
      throw fehler;
    }
    pausen.set(FEHLVERSUCHE, fehlversuche + 1);
    log.warn({ grund: fehler.message }, 'Lizenzdatei nicht gelesen, der letzte Stand bleibt');
  }
}

/**
 * Für Prüfung und Installation eines Pakets aus der privaten Quelle: liest die Datei frisch und wirft `PaketFehler`, wenn das Modul
 * fehlt, ruht oder die Quelle nicht antwortet. So wirkt ein neuer Kauf sofort.
 */
export async function lizenzVerlangen({ zugaenge: { kern }, holen, zugang }: Abhaengigkeiten, { kennung, herausgeber }: { kennung: string; herausgeber: string }, jetzt: Date): Promise<void> {
  const eintrag = zugang === undefined ? undefined : (await lizenzLesen(kern, zugang, holen)).get(kennung);
  if (eintrag === undefined) {
    throw abgelehnt(KEINE_LIZENZ);
  }
  const lizenz = { ...eintrag, gelesenAm: jetzt, installiertAm: jetzt, quelleGelesenAm: jetzt };
  const stand = lizenzStand(lizenz, jetzt);
  if (stand.art === 'ruht') {
    throw abgelehnt(ruhtText(lizenz, stand.grund, herausgeber, jetzt));
  }
}
