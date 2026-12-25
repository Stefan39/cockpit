/**
 * Die aufgehobenen Pakete in `cockpit.modul_paket` (COPI-261): je Modul mit Code der aktive und der vorige Stand, als das Archiv,
 * das geholt wurde. Damit kommt der Code auch ohne die Quelle zurück, etwa nach einem Restore bei beendeter Lizenz.
 *
 * Die Zeilen gelten als fremd, denn wer die Rolle des Cockpits hat, kann sie ändern: Was gespeichert und was herausgegeben wird,
 * entscheidet allein das Archiv selbst mit der Signatur des Herausgebers, nie eine Angabe daneben und nie `COCKPIT_FREMDER_CODE`.
 */
import type { Abfrager } from '../auth/protokoll.js';
import { signaturPruefenModul, summeBilden } from '../module/code/signatur.js';
import { manifestAusText } from '../module/manifest/schema.js';
import { ARCHIV_HOECHSTENS, archivEntpacken, MANIFEST_DATEI, MANIFEST_HOECHSTENS, PaketFehler, type Paket } from './paket.js';
import { herkunftText } from './quelle.js';

/** Ein Paket, wie es in die Tabelle kommt. */
export interface GespeichertesPaket {
  readonly kennung: string;
  readonly version: string;
  /** Die Inhaltssumme aller Dateien. */
  readonly summe: string;
  readonly herkunft: string;
  readonly archiv: Uint8Array;
}

export function paketEintrag(kennung: string, { quelle, version, commit, inhaltSumme, archiv }: Paket): GespeichertesPaket {
  return { kennung, version, summe: inhaltSumme, herkunft: herkunftText(quelle, version, commit), archiv };
}

/** Ob diese Dateien ein Paket mit Code sind, das der Herausgeber für genau dieses Modul in dieser Version unterschrieben hat. */
export function vomHerausgeber(dateien: ReadonlyMap<string, Uint8Array>, kennung: string, version: string): boolean {
  const inhalt = Buffer.from(dateien.get(MANIFEST_DATEI) ?? []);
  // Vor dem Parsen: dieselbe Grenze wie beim Holen.
  if (inhalt.length > MANIFEST_HOECHSTENS) {
    return false;
  }
  const gelesen = manifestAusText(inhalt.toString('utf8'));
  return (
    gelesen.ok &&
    gelesen.manifest.kennung === kennung &&
    gelesen.manifest.version === version &&
    gelesen.manifest.code !== undefined &&
    signaturPruefenModul({ roh: dateien }, gelesen.manifest) === 'gueltig'
  );
}

/** Ob das Archiv den Inhalt mit dieser Summe trägt und vom Herausgeber stammt. */
function echt({ kennung, version, summe, archiv }: Omit<GespeichertesPaket, 'herkunft'>): boolean {
  try {
    const dateien = archivEntpacken(archiv);
    return summeBilden(dateien) === summe && vomHerausgeber(dateien, kennung, version);
  } catch (fehler) {
    if (fehler instanceof PaketFehler) {
      return false;
    }
    throw fehler;
  }
}

/**
 * Legt das Paket auf den Platz `aktiv` und schiebt den bisherigen Stand nach `voriger`; derselbe Stand noch einmal ersetzt nur
 * `aktiv`. Ohne Code oder gültige Signatur geschieht nichts. Der Aufrufer öffnet die Transaktion, in der auch der Eintrag des Moduls steht.
 */
export async function paketMerken(db: Abfrager, eintrag: GespeichertesPaket): Promise<void> {
  if (!echt(eintrag)) {
    return;
  }
  const { kennung, version, summe, herkunft, archiv } = eintrag;
  const ersetzen = `ON CONFLICT (kennung, platz) DO UPDATE
    SET version = excluded.version, summe = excluded.summe, herkunft = excluded.herkunft, archiv = excluded.archiv, gespeichert_am = excluded.gespeichert_am`;
  await db.query(
    `INSERT INTO cockpit.modul_paket (kennung, platz, version, summe, herkunft, archiv, gespeichert_am)
     SELECT kennung, 'voriger', version, summe, herkunft, archiv, gespeichert_am FROM cockpit.modul_paket
      WHERE kennung = $1 AND platz = 'aktiv' AND (version, summe) IS DISTINCT FROM ($2::text, $3::text)
     ${ersetzen}`,
    [kennung, version, summe],
  );
  await db.query(`INSERT INTO cockpit.modul_paket (kennung, platz, version, summe, herkunft, archiv) VALUES ($1, 'aktiv', $2, $3, $4, $5) ${ersetzen}`, [
    kennung,
    version,
    summe,
    herkunft,
    Buffer.from(archiv),
  ]);
}

/** Ob eine Zeile diesen Stand nennt, ohne das Archiv zu laden; ob sie taugt, sagt erst `paketHolen`. */
export async function paketDa(db: Abfrager, kennung: string, version: string, summe: string): Promise<boolean> {
  const ergebnis = await db.query('SELECT 1 FROM cockpit.modul_paket WHERE kennung = $1 AND version = $2 AND summe = $3 LIMIT 1', [kennung, version, summe]);
  return ergebnis.rows.length > 0;
}

/** Das Archiv zu genau diesem Stand, wenn es die Prüfung besteht. */
export async function paketHolen(db: Abfrager, kennung: string, version: string, summe: string): Promise<Buffer | undefined> {
  // Die Grenze gilt schon beim Lesen: Die der Tabelle kann ihr Eigentümer entfernen.
  const ergebnis = await db.query<{ archiv: Buffer }>(
    'SELECT archiv FROM cockpit.modul_paket WHERE kennung = $1 AND version = $2 AND summe = $3 AND octet_length(archiv) <= $4 ORDER BY platz',
    [kennung, version, summe, ARCHIV_HOECHSTENS],
  );
  return ergebnis.rows.find(({ archiv }) => echt({ kennung, version, summe, archiv }))?.archiv;
}
