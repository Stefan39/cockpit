/**
 * Kanäle, Regeln und persönliche Wege in der Datenbank (COPI-259, E7/E8; Migration 0069). Ein Kanal wird nur angelegt und
 * entfernt (markiert), eine Regel und ein persönlicher Weg nur angehängt — die jüngste Zeile gilt (`regeln.ts`). Das Geheimnis
 * eines Kanals geht verschlüsselt in die Datenbank und kommt nur für den Moment des Sendens entschlüsselt heraus
 * (`kanalLaden`); die Liste für die Seite (`kanaeleLesen`) liest es nie, nur ob eines da ist.
 */
import type pg from 'pg';
import { inTransaktion } from '../datenbank/transaktion.js';
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { nichtGesperrtSql } from '../auth/zweiter-faktor.js';
import type { Tresor } from '../geheimnisse/tresor.js';
import type { EreignisArt } from '../module/manifest/registry.js';
import { KANAL_ARTEN, type GeladenerKanal, type KanalArt } from './kanaele.js';
import { aktiveWege, geltendeKanaele, type PersoenlicherWeg, type RegelZeile, type WegZeile } from './regeln.js';

/** Ein Kanal für die Seite: ohne Geheimnis, nur mit der Angabe, ob eines hinterlegt ist. */
export interface KanalAnsicht {
  readonly id: number;
  readonly art: KanalArt;
  readonly name: string;
  readonly ziel: string | undefined;
  readonly geheimnisHinterlegt: boolean;
}

export class KanalFehler extends Error {
  constructor(readonly grund: 'kein-schluessel' | 'ungueltig') {
    super(grund);
    this.name = 'KanalFehler';
  }
}

interface KanalZeile {
  id: string;
  art: KanalArt;
  name: string;
  ziel: string | null;
  hinterlegt: boolean;
}

/** Die Kanäle der Instanz, die nicht entfernt sind, ältere zuerst. */
export async function kanaeleLesen(db: Abfrager): Promise<KanalAnsicht[]> {
  const ergebnis = await db.query<KanalZeile>('SELECT id, art, name, ziel, geheimnis IS NOT NULL AS hinterlegt FROM cockpit.ereignis_kanal WHERE geloescht_am IS NULL ORDER BY id');
  return ergebnis.rows.map((zeile) => ({ id: Number(zeile.id), art: zeile.art, name: zeile.name, ziel: zeile.ziel ?? undefined, geheimnisHinterlegt: zeile.hinterlegt }));
}

export type KanalLaden = { readonly ok: true; readonly kanal: GeladenerKanal } | { readonly ok: false; readonly grund: 'kanal-geloescht' | 'kein-schluessel' };

/** Der Kanal mit entschlüsseltem Geheimnis. Ohne Tresor (oder mit einem anderen Schlüssel) `kein-schluessel`, entfernt `kanal-geloescht`. */
export async function kanalLaden(db: Abfrager, tresor: Tresor | undefined, id: number): Promise<KanalLaden> {
  const ergebnis = await db.query<{ art: KanalArt; name: string; ziel: string | null; geheimnis: Buffer | null }>(
    'SELECT art, name, ziel, geheimnis FROM cockpit.ereignis_kanal WHERE id = $1 AND geloescht_am IS NULL',
    [id],
  );
  const zeile = ergebnis.rows[0];
  if (zeile === undefined) {
    return { ok: false, grund: 'kanal-geloescht' };
  }
  let geheimnis: string | undefined;
  if (zeile.geheimnis !== null) {
    try {
      geheimnis = tresor?.entschluesseln(zeile.geheimnis);
    } catch {
      geheimnis = undefined;
    }
    if (geheimnis === undefined) {
      return { ok: false, grund: 'kein-schluessel' };
    }
  }
  return { ok: true, kanal: { id, art: zeile.art, name: zeile.name, ziel: zeile.ziel ?? undefined, geheimnis } };
}

export interface NeuerKanal {
  readonly art: KanalArt;
  readonly name: string;
  readonly ziel?: string | undefined;
  readonly geheimnis?: string | undefined;
  readonly von: string;
}

/** Legt einen Kanal an und protokolliert es in derselben Transaktion; ein Geheimnis braucht den Tresor. Gibt die Nummer zurück. */
export async function kanalAnlegen(pool: pg.Pool, tresor: Tresor | undefined, kanal: NeuerKanal): Promise<number> {
  if (!KANAL_ARTEN.includes(kanal.art)) {
    throw new KanalFehler('ungueltig');
  }
  if (kanal.geheimnis !== undefined && tresor === undefined) {
    throw new KanalFehler('kein-schluessel');
  }
  const geheimnis = kanal.geheimnis === undefined ? null : tresor?.verschluesseln(kanal.geheimnis);
  const id = await inTransaktion(pool, async (client) => {
    const ergebnis = await client.query<{ id: string }>(
      'INSERT INTO cockpit.ereignis_kanal (art, name, ziel, geheimnis, angelegt_von) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [kanal.art, kanal.name, kanal.ziel ?? null, geheimnis ?? null, kanal.von],
    );
    const neu = Number(ergebnis.rows[0]?.id);
    await protokollSchreiben(client, { art: 'kanal_angelegt', akteur: kanal.von, einzelheiten: { kanal_id: neu, weg: kanal.art } });
    return neu;
  });
  if (id === undefined) {
    throw new KanalFehler('ungueltig');
  }
  return id;
}

/** Markiert einen Kanal als entfernt. `false`, wenn es ihn nicht (mehr) gibt. */
export async function kanalEntfernen(pool: pg.Pool, id: number, von: string): Promise<boolean> {
  const entfernt = await inTransaktion(pool, async (client) => {
    const ergebnis = await client.query('UPDATE cockpit.ereignis_kanal SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1 AND geloescht_am IS NULL', [id, von]);
    if (ergebnis.rowCount !== 1) {
      return undefined;
    }
    await protokollSchreiben(client, { art: 'kanal_entfernt', akteur: von, einzelheiten: { kanal_id: id } });
    return true;
  });
  return entfernt === true;
}

/** Alle Regelzeilen (auch die abgelösten): `geltendeKanaele` wählt die jüngste je Kanal. */
export async function regelnLesen(db: Abfrager, schluessel?: string): Promise<RegelZeile[]> {
  const ergebnis = await db.query<{ id: string; schluessel: string; kanal_id: string; aktiv: boolean }>(
    'SELECT id, schluessel, kanal_id, aktiv FROM cockpit.ereignis_regel WHERE ($1::text IS NULL OR schluessel = $1) ORDER BY id',
    [schluessel ?? null],
  );
  return ergebnis.rows.map((zeile) => ({ id: Number(zeile.id), schluessel: zeile.schluessel, kanalId: Number(zeile.kanal_id), aktiv: zeile.aktiv }));
}

const REGEL_WERT = /^([^|]{1,127})\|([1-9][0-9]{0,15})$/;

/**
 * Setzt die Regeln auf die Auswahl `wahl` (Einträge `<Schlüssel>|<Kanal>`): je Paar aus Ereignisart des Katalogs und Kanal, der nicht
 * entfernt ist, eine neue Zeile, wenn sich der geltende Stand ändert. Ein Eintrag mit unbekannter Ereignisart oder unbekanntem
 * oder entferntem Kanal verwirft alles (`undefined`, keine Zeile). Liefert die Zahl der geänderten Paare.
 */
export async function regelnSetzen(pool: pg.Pool, von: string, wahl: ReadonlySet<string>, katalog: readonly EreignisArt[]): Promise<{ readonly geaendert: number } | undefined> {
  const schluessel = new Set(katalog.map((art) => art.schluessel));
  return inTransaktion(pool, async (client) => {
    const kanaele = (await kanaeleLesen(client)).map((kanal) => kanal.id);
    for (const eintrag of wahl) {
      const treffer = REGEL_WERT.exec(eintrag);
      if (treffer === null || !schluessel.has(treffer[1] ?? '') || !kanaele.includes(Number(treffer[2]))) {
        return undefined;
      }
    }
    const zeilen = await regelnLesen(client);
    let geaendert = 0;
    for (const art of katalog) {
      const gilt = new Set(geltendeKanaele(zeilen, art.schluessel));
      for (const kanalId of kanaele) {
        const will = wahl.has(`${art.schluessel}|${String(kanalId)}`);
        if (will === gilt.has(kanalId)) {
          continue;
        }
        const ergebnis = await client.query<{ id: string }>('INSERT INTO cockpit.ereignis_regel (schluessel, kanal_id, aktiv, gesetzt_von) VALUES ($1, $2, $3, $4) RETURNING id', [art.schluessel, kanalId, will, von]);
        await protokollSchreiben(client, { art: 'regel_geaendert', akteur: von, einzelheiten: { regel_id: Number(ergebnis.rows[0]?.id), kanal_id: kanalId, weg: will ? 'aktiviert' : 'deaktiviert' } });
        geaendert++;
      }
    }
    return { geaendert };
  });
}

/** Alle Zeilen der persönlichen Wege (auch die abgelösten), optional nur eines Kontos oder einer Ereignisart. */
export async function wegeLesen(db: Abfrager, filter: { readonly benutzerId?: string; readonly schluessel?: string } = {}): Promise<WegZeile[]> {
  const ergebnis = await db.query<{ id: string; benutzer_id: string; schluessel: string; weg: PersoenlicherWeg; aktiv: boolean }>(
    'SELECT id, benutzer_id, schluessel, weg, aktiv FROM cockpit.konto_weg WHERE ($1::text IS NULL OR benutzer_id = $1) AND ($2::text IS NULL OR schluessel = $2) ORDER BY id',
    [filter.benutzerId ?? null, filter.schluessel ?? null],
  );
  return ergebnis.rows.map((zeile) => ({ id: Number(zeile.id), benutzerId: zeile.benutzer_id, schluessel: zeile.schluessel, weg: zeile.weg, aktiv: zeile.aktiv }));
}

/** Hängt die Wahl eines Weges an. Die Prüfung, ob das Konto ihn wählen darf, liegt beim Aufrufer (`wegErlaubt`). */
export async function wegSetzen(db: Abfrager, benutzerId: string, schluessel: string, weg: PersoenlicherWeg, aktiv: boolean): Promise<void> {
  await db.query('INSERT INTO cockpit.konto_weg (benutzer_id, schluessel, weg, aktiv) VALUES ($1, $2, $3, $4)', [benutzerId, schluessel, weg, aktiv]);
}

/**
 * Setzt die persönlichen Wege eines Kontos auf die Auswahl `wahl` (Einträge `<Schlüssel>|<Weg>`), soweit es sie überhaupt wählen
 * kann (`moeglich`, aus `wegeAngebot`). Enthält die Auswahl etwas anderes, passiert nichts (`undefined`). Je geänderte Wahl eine neue
 * Zeile, für Unverändertes keine. Liefert die Zahl der Änderungen.
 */
export async function wegeSetzen(pool: pg.Pool, benutzerId: string, moeglich: ReadonlySet<string>, wahl: ReadonlySet<string>): Promise<number | undefined> {
  if ([...wahl].some((eintrag) => !moeglich.has(eintrag))) {
    return undefined;
  }
  return inTransaktion(pool, async (client) => {
    const zeilen = await wegeLesen(client, { benutzerId });
    const gilt = new Set<string>();
    for (const eintrag of moeglich) {
      const [schluessel = '', weg = ''] = eintrag.split('|');
      if (aktiveWege(zeilen, schluessel).some((aktiv) => aktiv.weg === weg)) {
        gilt.add(eintrag);
      }
    }
    let geaendert = 0;
    // Erst die gewählten in der Reihenfolge der Auswahl, dann die abgewählten.
    for (const eintrag of [...wahl, ...[...moeglich].filter((kandidat) => !wahl.has(kandidat))]) {
      const will = wahl.has(eintrag);
      if (will !== gilt.has(eintrag)) {
        const [schluessel = '', weg = ''] = eintrag.split('|');
        await wegSetzen(client, benutzerId, schluessel, weg as PersoenlicherWeg, will);
        geaendert++;
      }
    }
    return geaendert;
  });
}

/** Die Mail-Adresse eines Kontos, das weder gelöscht noch gesperrt ist (`nichtGesperrtSql`); `trotzSperre` nur für `mailTrotzSperre`. */
export async function kontoAdresseLesen(db: Abfrager, kontoId: string, trotzSperre = false): Promise<string | undefined> {
  const ergebnis = await db.query<{ email: string }>(`SELECT u.email FROM cockpit."user" u WHERE u.id = $1 AND u.geloescht_am IS NULL AND ($2::boolean OR ${nichtGesperrtSql('u')})`, [kontoId, trotzSperre]);
  return ergebnis.rows[0]?.email;
}
