/**
 * Eigene Rollen in der Datenbank (COPI-259, Migration 0065): Lesen, Speichern, Vergeben und Entziehen. Jede Änderung und ihr
 * Protokolleintrag laufen in einer Transaktion (`inTransaktion`): beides gilt oder keins von beidem.
 *
 * Der Stand einer Rolle ist angehängt; die jüngste Zeile gilt. Eine gelöschte Rolle und eine entzogene Vergabe zählen für
 * niemanden. Wer hier schreibt, hat vorher geprüft, was er darf (`eigene-rollen.ts`); die Datenbank sperrt nur, dass ein
 * Betreuer eine eigene Rolle bekommt.
 *
 * `zugangLesenMitEigenenRollen` ist die Zugang-Schicht: sie vereinigt die Grundrechte mit den Bündeln der eigenen Rollen,
 * setzt `eigeneModule` und die Modulrechte (`modulRechte`, COPI-260). Der Betreuer bekommt davon nichts (Trigger und hier); für ihn ergänzt sie stattdessen die Admin-Vertretung.
 */
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { inTransaktion } from '../datenbank/transaktion.js';
import { VERTRETUNG_RECHTE, vertretungLesen } from './admin-vertretung.js';
import { rechteBerechnen, ROLLE_BETREUER, type Rolle, type Zugang, type ZugangLesen } from './berechtigung.js';
import { registryJeAnfrage } from '../server/registry-je-anfrage.js';
import { kernRechteAus, modulRechteBerechnen, moduleAus, type EigeneRolle } from './eigene-rollen.js';
import { protokollSchreiben, type Abfrager, type Einzelheiten, type ProtokollArt } from './protokoll.js';

interface StandZeile {
  id: string;
  name: string;
  rechte: string[];
  module: string[];
}

const alsRolle = (zeile: StandZeile): EigeneRolle => ({ id: Number(zeile.id), name: zeile.name, rechte: zeile.rechte, module: zeile.module });

/** Der jüngste Stand je nicht gelöschter Rolle, als Teilabfrage (Spalten `id`, `name`, `rechte`, `module`). */
const JUENGSTE_STAENDE = `
  SELECT DISTINCT ON (s.rolle_id) s.rolle_id AS id, s.name, s.rechte, s.module
    FROM cockpit.eigene_rolle_stand s
    JOIN cockpit.eigene_rolle r ON r.id = s.rolle_id
   WHERE r.geloescht_am IS NULL
   ORDER BY s.rolle_id, s.id DESC`;

/** Alle eigenen Rollen mit ihrem jüngsten Stand, nach Name. */
export async function eigeneRollenLesen(db: Abfrager): Promise<readonly EigeneRolle[]> {
  const ergebnis = await db.query<StandZeile>(`SELECT id, name, rechte, module FROM (${JUENGSTE_STAENDE}) AS stand ORDER BY lower(name), id`);
  return ergebnis.rows.map(alsRolle);
}

/** Die eigenen Rollen eines Kontos: offene Vergaben, nicht gelöschte Rollen. */
export async function kontoRollenLesen(db: Abfrager, benutzerId: string): Promise<readonly EigeneRolle[]> {
  const ergebnis = await db.query<StandZeile>(
    `SELECT stand.id, stand.name, stand.rechte, stand.module
       FROM cockpit.konto_eigene_rolle k
       JOIN (${JUENGSTE_STAENDE}) AS stand ON stand.id = k.rolle_id
      WHERE k.benutzer_id = $1 AND k.entzogen_am IS NULL
      ORDER BY lower(stand.name), stand.id`,
    [benutzerId],
  );
  return ergebnis.rows.map(alsRolle);
}

/** Wie viele nicht gelöschte Konten die Rolle gerade haben. */
export async function rollenTraegerZaehlen(db: Abfrager, rolleId: number): Promise<number> {
  const ergebnis = await db.query<{ anzahl: string }>(
    `SELECT count(*) AS anzahl FROM cockpit.konto_eigene_rolle k JOIN cockpit."user" u ON u.id = k.benutzer_id
      WHERE k.rolle_id = $1 AND k.entzogen_am IS NULL AND u.geloescht_am IS NULL`,
    [rolleId],
  );
  return Number(ergebnis.rows[0]?.anzahl ?? 0);
}

async function protokollieren(client: Abfrager, art: ProtokollArt, von: string, einzelheiten: Einzelheiten, ziel?: string): Promise<void> {
  await protokollSchreiben(client, { art, akteur: von, ...(ziel === undefined ? {} : { ziel }), einzelheiten });
}

export interface RollenEingabe {
  readonly name: string;
  readonly rechte: readonly string[];
  readonly module: readonly string[];
  readonly von: string;
}

async function standAnhaengen(client: pg.PoolClient, rolleId: number, eingabe: RollenEingabe): Promise<void> {
  await client.query('INSERT INTO cockpit.eigene_rolle_stand (rolle_id, name, rechte, module, gesetzt_von) VALUES ($1, $2, $3, $4, $5)', [
    rolleId,
    eingabe.name,
    eingabe.rechte,
    eingabe.module,
    eingabe.von,
  ]);
}

/** Legt eine Rolle an. Gibt ihre Nummer zurück. */
export async function eigeneRolleAnlegen(pool: pg.Pool, eingabe: RollenEingabe): Promise<number> {
  const id = await inTransaktion(pool, async (client) => {
    const rolle = await client.query<{ id: string }>('INSERT INTO cockpit.eigene_rolle (angelegt_von) VALUES ($1) RETURNING id', [eingabe.von]);
    const rolleId = Number(rolle.rows[0]?.id);
    await standAnhaengen(client, rolleId, eingabe);
    await protokollieren(client, 'eigene_rolle_geaendert', eingabe.von, { rolle_id: rolleId, weg: 'angelegt' });
    return rolleId;
  });
  return id ?? 0;
}

/** Hängt einen neuen Stand an eine bestehende Rolle. `false`: die Rolle gibt es nicht (mehr). */
export async function eigeneRolleSpeichern(pool: pg.Pool, rolleId: number, eingabe: RollenEingabe): Promise<boolean> {
  const gespeichert = await inTransaktion(pool, async (client) => {
    const da = await client.query('SELECT 1 FROM cockpit.eigene_rolle WHERE id = $1 AND geloescht_am IS NULL FOR UPDATE', [rolleId]);
    if (da.rowCount === 0) {
      return undefined;
    }
    await standAnhaengen(client, rolleId, eingabe);
    await protokollieren(client, 'eigene_rolle_geaendert', eingabe.von, { rolle_id: rolleId, weg: 'geaendert' });
    return true;
  });
  return gespeichert === true;
}

/** Markiert eine Rolle als gelöscht; alle Vergaben zählen damit nicht mehr. `false`: die Rolle gibt es nicht (mehr). */
export async function eigeneRolleLoeschen(pool: pg.Pool, rolleId: number, von: string): Promise<boolean> {
  const erledigt = await inTransaktion(pool, async (client) => {
    const ergebnis = await client.query('UPDATE cockpit.eigene_rolle SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1 AND geloescht_am IS NULL', [rolleId, von]);
    if (ergebnis.rowCount === 0) {
      return undefined;
    }
    await protokollieren(client, 'eigene_rolle_geaendert', von, { rolle_id: rolleId, weg: 'geloescht' });
    return true;
  });
  return erledigt === true;
}

/**
 * Gibt einem Konto eine Rolle. `false`: die Rolle gibt es nicht (mehr) oder das Konto hat sie schon. Bei einem Betreuer wirft
 * die Datenbank (Trigger).
 */
export async function kontoRolleVergeben(pool: pg.Pool, benutzerId: string, rolleId: number, von: string): Promise<boolean> {
  const vergeben = await inTransaktion(pool, async (client) => {
    const ergebnis = await client.query(
      `INSERT INTO cockpit.konto_eigene_rolle (benutzer_id, rolle_id, vergeben_von)
       SELECT $1, r.id, $3 FROM cockpit.eigene_rolle r WHERE r.id = $2 AND r.geloescht_am IS NULL
       ON CONFLICT (benutzer_id, rolle_id) WHERE entzogen_am IS NULL DO NOTHING`,
      [benutzerId, rolleId, von],
    );
    if (ergebnis.rowCount === 0) {
      return undefined;
    }
    await protokollieren(client, 'eigene_rolle_vergeben', von, { rolle_id: rolleId }, benutzerId);
    return true;
  });
  return vergeben === true;
}

/** Nimmt einem Konto eine Rolle. `false`: das Konto hatte sie nicht. */
export async function kontoRolleEntziehen(pool: pg.Pool, benutzerId: string, rolleId: number, von: string): Promise<boolean> {
  const entzogen = await inTransaktion(pool, async (client) => {
    const ergebnis = await client.query(
      'UPDATE cockpit.konto_eigene_rolle SET entzogen_am = now(), entzogen_von = $3 WHERE benutzer_id = $1 AND rolle_id = $2 AND entzogen_am IS NULL',
      [benutzerId, rolleId, von],
    );
    if (ergebnis.rowCount === 0) {
      return undefined;
    }
    await protokollieren(client, 'eigene_rolle_entzogen', von, { rolle_id: rolleId }, benutzerId);
    return true;
  });
  return entzogen === true;
}

/**
 * Entzieht einem Konto alle offenen eigenen Rollen, in der Transaktion der Betreuer-Übergabe (ein Betreuer hat nie eine).
 * `entzogenVon` muss ein Konto sein (Fremdschlüssel); `akteur` ist der Handelnde der Übergabe (auch `konsole`).
 */
export async function eigeneRollenEntziehenFuerUebergabe(client: pg.PoolClient, benutzerId: string, akteur: string, entzogenVon: string): Promise<void> {
  const entzogen = await client.query<{ rolle_id: string }>(
    'UPDATE cockpit.konto_eigene_rolle SET entzogen_am = now(), entzogen_von = $2 WHERE benutzer_id = $1 AND entzogen_am IS NULL RETURNING rolle_id',
    [benutzerId, entzogenVon],
  );
  for (const zeile of entzogen.rows) {
    await protokollieren(client, 'eigene_rolle_entzogen', akteur, { rolle_id: Number(zeile.rolle_id) }, benutzerId);
  }
}

/** Was die Schicht je Anfrage ergänzt: bei Betreuern die Vertretung, bei allen anderen die eigenen Rollen. Genau eine Abfrage. */
interface Ergaenzung {
  readonly rollen: readonly EigeneRolle[];
  readonly vertretungBis: Date | undefined;
}

/** Je Anfrage höchstens einmal lesen: mehrere Zugangsleser-Aufrufe derselben Anfrage teilen sich die Abfrage. */
const abfragen = new WeakMap<FastifyRequest, { readonly benutzerId: string; readonly ergaenzung: Promise<Ergaenzung> }>();

async function ergaenzungLesen(pool: pg.Pool, benutzerId: string, betreuer: boolean, jetzt: Date): Promise<Ergaenzung> {
  if (betreuer) {
    return { rollen: [], vertretungBis: (await vertretungLesen(pool, benutzerId, jetzt))?.bis };
  }
  return { rollen: await kontoRollenLesen(pool, benutzerId), vertretungBis: undefined };
}

function ergaenzungJeAnfrage(request: FastifyRequest, pool: pg.Pool, benutzerId: string, betreuer: boolean, jetzt: Date): Promise<Ergaenzung> {
  const bekannt = abfragen.get(request);
  if (bekannt?.benutzerId === benutzerId) {
    return bekannt.ergaenzung;
  }
  const ergaenzung = ergaenzungLesen(pool, benutzerId, betreuer, jetzt);
  abfragen.set(request, { benutzerId, ergaenzung });
  return ergaenzung;
}

/**
 * Die Zugang-Schicht für eigene Rollen und die Admin-Vertretung: ergänzt Rechte und sichtbare Module aus den Bündeln des Kontos,
 * und für einen Betreuer, der gerade vertritt (E5), die Rechte des Betriebs-Admins ohne `betreuer_zugriff_freigeben`
 * (`VERTRETUNG_RECHTE`). Ohne Sitzung und ohne zweiten Faktor bleibt der Zugang, wie er ist; der Betreuer bekommt nie eine eigene
 * Rolle und die Vertretung nie `eigeneModule`: Fachmodule bleiben ihm ohne Freigabe zu. Ein Bündel ist nie größer als das, was
 * sein Ersteller hatte (`buendelPruefen`), und `rohbefunde_sehen` steckt in keinem (`rechteBerechnen` filtert es zusätzlich).
 */
export function zugangLesenMitEigenenRollen(basis: ZugangLesen, pool: pg.Pool, jetzt: () => Date = () => new Date()): ZugangLesen {
  return async (request): Promise<Zugang> => {
    const zugang = await basis(request);
    if (!zugang.angemeldet || !zugang.zweiterFaktorAktiv || zugang.benutzerId === undefined || zugang.rolle === undefined) {
      return zugang;
    }
    const betreuer = zugang.rolle === ROLLE_BETREUER;
    const [{ rollen, vertretungBis }, stand] = await Promise.all([ergaenzungJeAnfrage(request, pool, zugang.benutzerId, betreuer, jetzt()), registryJeAnfrage(request, pool)]);
    const ergaenzt = zugangErgaenzen(zugang, zugang.rolle, rollen, vertretungBis);
    // Modulrechte (COPI-260) zuletzt: sie hängen an den Modulen, die der ergänzte Zugang sieht. Die Vertretung gibt keine: die
    // vertretende Person bleibt Betreuer und hat die Modulrechte des Betreuers (F4).
    return { ...ergaenzt, modulRechte: new Set([...(zugang.modulRechte ?? []), ...modulRechteBerechnen(ergaenzt, rollen, stand)]) };
  };
}

/** Rechte und Module aus Vertretung oder eigenen Rollen; erweitert, was ankommt (Vereinigung): spätere Schichten (Vorschau) bauen darauf auf. */
function zugangErgaenzen(zugang: Zugang, rolle: Rolle, rollen: readonly EigeneRolle[], vertretungBis: Date | undefined): Zugang {
  if (vertretungBis !== undefined) {
    return { ...zugang, rechte: new Set([...(zugang.rechte ?? []), ...VERTRETUNG_RECHTE]), vertretungBis };
  }
  if (rollen.length === 0) {
    return zugang;
  }
  const eigene = rechteBerechnen({ rolle, zweiterFaktorAktiv: true, betreiberInstanz: zugang.betreiberInstanz === true, zusatz: kernRechteAus(rollen) });
  return {
    ...zugang,
    rechte: new Set([...(zugang.rechte ?? []), ...eigene]),
    eigeneModule: new Set([...(zugang.eigeneModule ?? []), ...moduleAus(rollen)]),
  };
}
