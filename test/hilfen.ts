/**
 * Gemeinsame Hilfen für die datenbankgestützten Tests (COPI-11).
 *
 * Kein Testfall, sondern Werkzeug: Formularkodierung, Cookie-Auslese und das
 * Anlegen eines Kontos samt echtem TOTP-Durchlauf. Letzteres bewusst über die
 * regulären Wege (Better Auth + die Routen aus COPI-10) statt über direkte
 * Schreibzugriffe auf `twoFactorEnabled` — sonst prüfte der Test seine eigene
 * Abkürzung statt den Zustand, den die Anwendung wirklich erzeugt.
 */
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { stringify as yamlText } from 'yaml';
import { mitBenutzerAnlage } from '../src/auth/benutzer-anlage.js';
import type { CockpitAuth } from '../src/auth/konfiguration.js';
import { modulBlockAusText } from '../src/module/block.js';
import { manifestAusBlock } from '../src/module/manifest/aus-block.js';
import { manifestPruefen } from '../src/module/manifest/schema.js';
import { modulEinspielen, pruefsummeBerechnen } from '../src/module/modul-speicher.js';
import { betreuerZugriffSetzen, type BetreuerZugriff } from '../src/module/betreuer-zugriff.js';
import { geheimnisAusUri } from '../src/server/routes/zwei-faktor.js';
import type { EingriffStatus } from '../src/status/eingriff.js';
import { qrAusSeiteLesen } from './qr-lesen.js';
import { SoftwareAuthenticator } from './webauthn-authenticator.js';

export const FORMULAR_KOPF = { 'content-type': 'application/x-www-form-urlencoded' };

/** Ein Formularkörper; eine Liste als Wert wird zu einem wiederholten Feld (Kontrollkästchen mit demselben Namen). */
export function formular(daten: Record<string, string | readonly string[]>): string {
  const parameter = new URLSearchParams();
  for (const [name, wert] of Object.entries(daten)) {
    for (const eintrag of typeof wert === 'string' ? [wert] : wert) {
      parameter.append(name, eintrag);
    }
  }
  return parameter.toString();
}

export function cookieKopf(setCookie: string | string[] | undefined): string {
  const cookies = typeof setCookie === 'string' ? [setCookie] : (setCookie ?? []);
  return cookies.map((eintrag) => eintrag.split(';')[0]).join('; ');
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Die `otpauth://`-URI trägt das Geheimnis base32-kodiert; Better Auth prüft
 * intern gegen den unkodierten Wert. Reine Kodierung, kein Krypto.
 */
export function base32Dekodieren(wert: string): string {
  let sammler = 0;
  let bits = 0;
  let ausgabe = '';
  for (const zeichen of wert.replace(/=+$/, '').toUpperCase()) {
    const index = BASE32_ALPHABET.indexOf(zeichen);
    if (index < 0) {
      continue;
    }
    sammler = (sammler << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      ausgabe += String.fromCharCode((sammler >> bits) & 0xff);
    }
  }
  return ausgabe;
}

export interface Konto {
  readonly id: string;
  readonly cookie: string;
  /** Base32-Geheimnis des TOTP-Faktors; leer ohne zweiten Faktor. */
  readonly geheimnis: string;
  /** Die einmal angezeigten Ersatzcodes; leer ohne zweiten Faktor. */
  readonly ersatzcodes: readonly string[];
}

/**
 * Liest die Ersatzcodes aus der Einrichtungsseite — wie eine Person, die sie
 * abschreibt. Sie werden nur dort ein einziges Mal angezeigt.
 */
export function ersatzcodesAusSeite(html: string): string[] {
  return [...html.matchAll(/<code>([A-Za-z0-9]{5}-[A-Za-z0-9]{5})<\/code>/g)].map(
    (treffer) => treffer[1] ?? '',
  );
}

export interface KontoWunsch {
  readonly email: string;
  readonly passwort: string;
  readonly name: string;
  readonly mitZweitemFaktor: boolean;
}

/** Legt ein Konto an und richtet auf Wunsch einen echten TOTP-Faktor ein. */
export async function kontoEinrichten(
  app: FastifyInstance,
  auth: CockpitAuth,
  wunsch: KontoWunsch,
): Promise<Konto> {
  const { headers, response } = await mitBenutzerAnlage(() =>
    auth.api.signUpEmail({
      body: { email: wunsch.email, password: wunsch.passwort, name: wunsch.name },
      returnHeaders: true,
    }),
  );
  let cookie = cookieKopf(headers.getSetCookie());
  if (!wunsch.mitZweitemFaktor) {
    return { id: response.user.id, cookie, geheimnis: '', ersatzcodes: [] };
  }

  const einrichten = await app.inject({
    method: 'POST',
    url: '/zwei-faktor/einrichten',
    headers: { ...FORMULAR_KOPF, cookie },
    payload: formular({ passwort: wunsch.passwort }),
  });
  // Wie ein Telefon: das Geheimnis kommt aus dem QR-Code, nicht aus einem Text.
  const geheimnis = geheimnisAusUri(qrAusSeiteLesen(einrichten.body));
  const { code } = await auth.api.generateTOTP({
    body: { secret: base32Dekodieren(geheimnis) },
  });
  const pruefen = await app.inject({
    method: 'POST',
    url: '/zwei-faktor/pruefen',
    headers: { ...FORMULAR_KOPF, cookie },
    payload: formular({ code }),
  });
  cookie = cookieKopf(pruefen.headers['set-cookie']) || cookie;
  return {
    id: response.user.id,
    cookie,
    geheimnis,
    ersatzcodes: ersatzcodesAusSeite(einrichten.body),
  };
}

/**
 * Richtet für ein Konto ohne Faktor einen Passkey ein — über die echten Routen aus
 * COPI-26, mit einem Software-Authenticator. Liefert das Gerät und die einmal
 * angezeigten Ersatzcodes.
 */
export async function passkeyEinrichten(
  app: FastifyInstance,
  konto: Konto,
  passwort: string,
  basisUrl: string,
): Promise<{ geraet: SoftwareAuthenticator; ersatzcodes: string[] }> {
  const optionen = await app.inject({
    method: 'POST',
    url: '/zwei-faktor/passkey/optionen',
    headers: { ...FORMULAR_KOPF, cookie: konto.cookie },
    payload: formular({ passwort }),
  });
  const geraet = new SoftwareAuthenticator();
  const antwort = await app.inject({
    method: 'POST',
    url: '/zwei-faktor/passkey/pruefen',
    headers: { ...FORMULAR_KOPF, cookie: konto.cookie },
    payload: formular({
      antwort: JSON.stringify(geraet.registrieren(optionen.json(), basisUrl)),
      name: 'Testgerät',
    }),
  });
  return { geraet, ersatzcodes: ersatzcodesAusSeite(antwort.body) };
}

/** Frischer TOTP-Code zu einem Base32-Geheimnis — von Better Auth selbst erzeugt. */
export async function totpCode(auth: CockpitAuth, geheimnis: string): Promise<string> {
  const { code } = await auth.api.generateTOTP({
    body: { secret: base32Dekodieren(geheimnis) },
  });
  return code;
}

/**
 * Löscht alle Konten, auch einen aktivierten Betreuer.
 *
 * Die Datenbank schützt einen aktivierten Betreuer vor Löschung und
 * Herabstufung (COPI-22, Trigger `user_betreuer_bleibt_bestehen`); nur die
 * Übergabe darf das, und sie sagt es der Datenbank mit der transaktionslokalen
 * Einstellung `cockpit.betreuer_aenderung`. Die Testaufräumung sagt es ebenso:
 * ein zurückgebliebener Betreuer würde sonst jedem folgenden Testlauf das
 * Aufräumen verwehren. Ein einfaches `DELETE FROM cockpit."user"` scheitert
 * in dem Fall — mit Absicht, es ist der Schutz, der hier getestet wird.
 */
export async function kontenLoeschen(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('cockpit.betreuer_aenderung', 'ja', true)");
    // Hochgeladene App-Symbole (COPI-101) verweisen auf ihr Konto.
    await client.query('DELETE FROM cockpit.app_symbol');
    // Ebenso der Lesestand des Posteingangs (COPI-112): ihn legt jede angemeldete Seite an.
    await client.query('DELETE FROM cockpit.posteingang_stand');
    await client.query('DELETE FROM cockpit.modul_gelesen');
    // Und der Stand des Posteingang-Push (COPI-116).
    await client.query('DELETE FROM cockpit.posteingang_push');
    // Und die Nachweise heruntergeladener Anhänge (COPI-110).
    await client.query('DELETE FROM cockpit.anhang_download');
    // Und Entscheidungen an Vorgängen (COPI-91).
    await client.query('DELETE FROM cockpit.entscheidung_begruendung');
    await client.query('DELETE FROM cockpit.entscheidung');
    // Und Erfassungen (COPI-260): sie verweisen auf das erfassende und das verwerfende Konto.
    await client.query('DELETE FROM cockpit.erfassung');
    // Und Aufträge zwischen Modulen (COPI-260): sie verweisen auf das beauftragende und das zurückziehende Konto.
    await client.query('DELETE FROM cockpit.auftrag');
    // Und Betreuer-Zugriffe, die ein Konto in der Oberfläche gesetzt hat (COPI-134); die per Server-Kommando bleiben.
    await client.query('DELETE FROM cockpit.modul_betreuer_zugriff WHERE gesetzt_von IS NOT NULL');
    // Und Wiederherstellungs-Links, die ein Konto in der Oberfläche ausgestellt hat (COPI-279).
    await client.query('DELETE FROM cockpit.zugang_wiederherstellung WHERE ausgestellt_von IS NOT NULL');
    // Und der Freigabemodus für Updates (COPI-141): ihn setzt immer ein Konto.
    await client.query('DELETE FROM cockpit.update_freigabemodus');
    // Und die Einstellungen der Navigation (COPI-259).
    await client.query('DELETE FROM cockpit.nav_gruppe');
    await client.query('DELETE FROM cockpit.nav_modul_gruppe');
    // Eigene Rollen (COPI-259): erst die Vergaben, dann Stände und Rollen, die alle auf Konten verweisen.
    for (const tabelle of ['konto_eigene_rolle', 'eigene_rolle_stand', 'eigene_rolle']) {
      await client.query(`DELETE FROM cockpit.${tabelle}`);
    }
    // Admin-Vertretungen (COPI-259, E5) und weitere Betreuer-Personen: ihre Zeilen verweisen auf Konten.
    await ereignisseAbraeumen(client);
    await kanaeleAbraeumen(client);
    // Erledigte Schritte der Ersteinrichtung (COPI-259, Migration 0070) verweisen auf das Konto.
    await client.query('DELETE FROM cockpit.einrichtung_schritt');
    await client.query('DELETE FROM cockpit.admin_vertretung');
    await client.query('DELETE FROM cockpit.betreuer_person');
    await client.query('DELETE FROM cockpit.konto_darstellung');
    await client.query('DELETE FROM cockpit.darstellung_standard');
    await dashboardsAbraeumen(client);
    await client.query('DELETE FROM cockpit."user"');
    await client.query('COMMIT');
  } catch (fehler) {
    await client.query('ROLLBACK');
    throw fehler;
  } finally {
    client.release();
  }
}

export interface ProtokollZeile {
  readonly art: string;
  readonly akteur: string;
  readonly ziel: string | null;
  readonly einzelheiten: Record<string, unknown>;
}

/**
 * Die höchste Nummer im Protokoll. Das Protokoll lässt sich nicht abräumen
 * (COPI-23), also zählen Tests nicht „alle Einträge", sondern die seit einer
 * Marke: `const marke = await protokollMarke(pool)`, Ablauf, dann
 * `protokollSeit(pool, marke)`.
 */
export async function protokollMarke(pool: pg.Pool): Promise<number> {
  const ergebnis = await pool.query<{ marke: string }>(
    'SELECT coalesce(max(id), 0)::text AS marke FROM cockpit.protokoll',
  );
  return Number(ergebnis.rows[0]?.marke ?? '0');
}

/** Alle Einträge nach einer Marke, in der Reihenfolge, in der sie entstanden sind. */
export async function protokollSeit(pool: pg.Pool, marke: number): Promise<ProtokollZeile[]> {
  const ergebnis = await pool.query<ProtokollZeile>(
    'SELECT art, akteur, ziel, einzelheiten FROM cockpit.protokoll WHERE id > $1 ORDER BY id',
    [marke],
  );
  return ergebnis.rows;
}

/**
 * Lässt das Schreiben einer Protokollart absichtlich scheitern — für Tests, die
 * zeigen, dass die Änderung und ihr Eintrag zu **einer** Transaktion gehören:
 * scheitert der Eintrag, darf die Änderung nicht bestehen bleiben.
 *
 * Legt einen Trigger auf `INSERT` mit Bedingung auf die Art an und liefert die
 * Funktion, die ihn wieder entfernt — im `finally` aufrufen. `art` steht nur als
 * Literal aus dem Test selbst hier ein (`einladung_erzeugt` und ähnlich).
 */
export async function protokollSchreibenScheitern(
  pool: pg.Pool,
  art: string,
): Promise<() => Promise<void>> {
  const name = `test_protokoll_scheitert_${art}`;
  await pool.query(`
    CREATE FUNCTION cockpit.${name}() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION '${name}'; END $$`);
  await pool.query(`
    CREATE TRIGGER ${name} BEFORE INSERT ON cockpit.protokoll
    FOR EACH ROW WHEN (NEW.art = '${art}') EXECUTE FUNCTION cockpit.${name}()`);
  return async () => {
    await pool.query(`DROP TRIGGER ${name} ON cockpit.protokoll`);
    await pool.query(`DROP FUNCTION cockpit.${name}()`);
  };
}

/**
 * Lässt jedes `INSERT` in eine Tabelle absichtlich scheitern — für Tests, die zeigen, dass mehrere
 * Schritte zu **einer** Transaktion gehören: scheitert der letzte, darf keiner der vorherigen
 * bestehen bleiben, und die Fehlermeldung der Datenbank darf nirgends nach außen gelangen
 * (`meldung` steht in der Ausnahme und lässt sich so in Antwort und Log suchen).
 *
 * `tabelle` und `meldung` stehen nur als Literale aus dem Test selbst hier ein. Liefert die Funktion,
 * die den Trigger wieder entfernt — im `finally` aufrufen.
 */
export async function einfuegenScheitern(
  pool: pg.Pool,
  tabelle: 'befund' | 'wache' | 'agent',
  meldung: string,
): Promise<() => Promise<void>> {
  const name = `test_${tabelle}_scheitert`;
  await pool.query(`
    CREATE OR REPLACE FUNCTION cockpit.${name}() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION '${meldung}'; END $$`);
  await pool.query(`DROP TRIGGER IF EXISTS ${name} ON cockpit.${tabelle}`);
  await pool.query(`
    CREATE TRIGGER ${name} BEFORE INSERT ON cockpit.${tabelle}
    FOR EACH ROW EXECUTE FUNCTION cockpit.${name}()`);
  return async () => {
    await pool.query(`DROP TRIGGER IF EXISTS ${name} ON cockpit.${tabelle}`);
    await pool.query(`DROP FUNCTION IF EXISTS cockpit.${name}()`);
  };
}

/**
 * Leert die Übernahme-Sperren (COPI-85, Migration 0030). Die Tabelle weist DELETE ab (nie löschen), deshalb TRUNCATE.
 * Vor `kontenLoeschen` aufrufen: eine Sperre hält ihr Konto (Fremdschlüssel ohne CASCADE).
 */
export async function sperrenLeeren(pool: pg.Pool): Promise<void> {
  await pool.query('TRUNCATE cockpit.vorgang_sperre RESTART IDENTITY');
}

/** Die Tabellen des Chats (Migration 0024). */
export const CHAT_TABELLEN = ['kanal', 'nachricht', 'nachricht_lesestand', 'push_abo', 'chat_verbrauch', 'chat_mail'] as const;

/**
 * Leert den Chat. Die Tabellen weisen DELETE ab (nie löschen), deshalb TRUNCATE; danach steht der Team-Kanal der
 * Migration wieder da. Vor `kontenLoeschen` aufrufen: Nachrichten halten ihre Konten (Fremdschlüssel ohne CASCADE).
 */
export async function chatLeeren(pool: pg.Pool): Promise<void> {
  await pool.query(`TRUNCATE ${CHAT_TABELLEN.map((tabelle) => `cockpit.${tabelle}`).join(', ')} RESTART IDENTITY`);
  await pool.query(`INSERT INTO cockpit.kanal (art) VALUES ('team')`);
}

/**
 * Führt `sql` so aus, wie es eine Kundeninstanz täte: **ohne** die Ausnahme der Testdatenbanken für `nie_loeschen()`
 * (0025). In einer eigenen Transaktion, die immer zurückgenommen wird — ein unerwartet gelungenes DELETE hinterlässt
 * also nichts. Für die Nachweise, dass die Datenbank Löschen abweist.
 */
export async function wieImBetrieb(pool: pg.Pool, sql: string, werte: unknown[] = []): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL cockpit.testdaten_loeschen = 'nein'");
    await client.query(sql, werte);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

/**
 * Macht aus einem eingespielten Modul eines zur Miete (COPI-261): Paket der privaten Quelle, letzter bezahlter Tag vor `tageHer`
 * Tagen (negativ: in der Zukunft), frisch gelesen. Herkunft und Version sind sonst unveränderlich; das geht nur hier, mit
 * abgeschalteten Triggern der Testdatenbank.
 */
export async function modulVermieten(pool: pg.Pool, kennung: string, tageHer: number): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query(`UPDATE cockpit.modul SET paket_version = coalesce(paket_version, '1.0.0'), view_schema = coalesce(view_schema, kennung), herkunft = $2 WHERE kennung = $1`, [kennung, `module.example.com/herausgeber/${kennung}@${'a'.repeat(40)}`]);
    await client.query(
      `INSERT INTO cockpit.modul_lizenz (modul_kennung, art, bis, gelesen_am) VALUES ($1, 'miete', current_date - $2::int, now())
       ON CONFLICT (modul_kennung) DO UPDATE SET bis = EXCLUDED.bis, gelesen_am = EXCLUDED.gelesen_am`,
      [kennung, tageHer],
    );
    await client.query('INSERT INTO cockpit.lizenz_pruefung (versucht_am, gelesen_am) VALUES (now(), now()) ON CONFLICT (id) DO UPDATE SET versucht_am = now(), gelesen_am = now()');
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

/** Die Wege durch die Kette (ADR 13.1), nur über erlaubte Kanten. */
const EINGRIFF_WEG: Readonly<Record<EingriffStatus, readonly EingriffStatus[]>> = {
  beantragt: [],
  freigegeben: ['freigegeben'],
  laeuft: ['freigegeben', 'laeuft'],
  erledigt: ['freigegeben', 'laeuft', 'erledigt'],
  fehlgeschlagen: ['freigegeben', 'laeuft', 'fehlgeschlagen'],
  zurueckgezogen: ['zurueckgezogen'],
};

export interface EingriffWerte {
  /** Ziel-Digest; ohne Angabe `sha256:bbb…`. */
  readonly ziel?: string;
  /** Der Weg zurück; ohne Angabe `sha256:aaa…`. */
  readonly vorher?: string;
  /** Die Version, die die Freigabe nennt; ohne Angabe `1.4.0`. */
  readonly zielVersion?: string;
}

/**
 * Legt einen Antrag an und bringt ihn per SQL in `status` — nur über erlaubte Kanten und so, wie Agent und Cockpit es
 * täten (COPI-41): die Freigabe nennt die Ziel-Version, und vor `erledigt` meldet sich ein Cockpit mit Ziel-Digest und
 * Ziel-Version. Diese Selbstmeldung bleibt danach stehen, wie nach einem echten Update. Gibt die Nummer zurück.
 */
export async function eingriffIn(pool: pg.Pool, status: EingriffStatus, werte: EingriffWerte = {}): Promise<number> {
  const ziel = werte.ziel ?? `sha256:${'b'.repeat(64)}`;
  const version = werte.zielVersion ?? '1.4.0';
  const zeile = await pool.query<{ id: number }>(
    `INSERT INTO cockpit.eingriff (art, ziel_digest, digest_vorher, beantragt_von)
     VALUES ('cockpit-image', $1, $2, 'konto-1') RETURNING id::int AS id`,
    [ziel, werte.vorher ?? `sha256:${'a'.repeat(64)}`],
  );
  const id = zeile.rows[0]?.id;
  if (id === undefined) {
    throw new Error('Kein Antrag angelegt');
  }
  for (const schritt of EINGRIFF_WEG[status]) {
    if (schritt === 'freigegeben') {
      await pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben', ziel_version = $2 WHERE id = $1`, [id, version]);
      continue;
    }
    if (schritt === 'erledigt') {
      await pool.query(
        `INSERT INTO cockpit.instanz (id, version, digest) VALUES (true, $1, $2)
         ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, digest = EXCLUDED.digest`,
        [`${version}+0123456`, ziel],
      );
    }
    await pool.query('UPDATE cockpit.eingriff SET status = $2 WHERE id = $1', [id, schritt]);
  }
  return id;
}

/**
 * Die Rückwege einer Seite (COPI-100): jeder runde Zurück-Knopf im Seitenkopf als `{ href, ziel }`. Eine Unterseite hat
 * genau einen; eine Hauptseite (Übersicht, Chat, Module, Meldungen, Mehr) keinen.
 */
export function rueckwege(html: string): { href: string; ziel: string }[] {
  return [...html.matchAll(/<a href="([^"]*)" class="seiten-zurueck" aria-label="Zurück zu ([^"]*)">/g)].map((m) => ({
    href: m[1] ?? '',
    ziel: m[2] ?? '',
  }));
}

/** Die Views des Demo-Moduls Eingang (`docs/demo`): die Modul-View und seit COPI-110 die Anhang-View. */
const EINGANG_VIEW_DATEIEN = ['docs/demo/v_modul_eingang.sql', 'docs/demo/v_modul_eingang_anhaenge.sql'];

/**
 * Legt die Views des Beispiel-Moduls Eingang an; die Fachmigrationen müssen schon eingespielt sein. Die Dateien werden erst
 * hier gelesen, nicht beim Import: Verbraucher, die diese Hilfen als Paket laden (COPI-250), haben `docs/demo` nicht.
 */
export async function eingangViewsAnlegen(pool: pg.Pool): Promise<void> {
  for (const datei of EINGANG_VIEW_DATEIEN) {
    await pool.query(readFileSync(datei, 'utf8'));
  }
}

/**
 * Gibt dem Betreuer ein eingespieltes Fachmodul frei (COPI-134) — über denselben Weg wie das Server-Kommando. Für Tests,
 * die ein Modul als Betreuer aufrufen; ohne Freigabe sieht er ein Fachmodul nicht.
 */
export async function betreuerDarf(pool: pg.Pool, kennung: string, stufe: BetreuerZugriff = 'entscheiden'): Promise<void> {
  const ergebnis = await betreuerZugriffSetzen(pool, { kennung, stufe });
  if (!ergebnis.ok) {
    throw new Error(`Betreuer-Zugriff für ${kennung} nicht gesetzt: ${ergebnis.grund}`);
  }
}

function navBlockText(kennung: string, art: string, rollen: string): string {
  return ['kennung: ' + kennung, `art: ${art}`, `menuename: "${kennung}"`, 'ansicht: liste-detail', 'view: v_modul_nav_test', 'spalten:', '  - { name: titel, label: "Titel" }', `rollen: [${rollen}]`, 'eingriffe: []', ''].join('\n');
}

/** Ein Modul mit Manifest in einer Gruppe für die Navigationstests (die View `v_modul_nav_test` legt der Test an). */
export async function navModulEinfuegen(pool: pg.Pool, kennung: string, art: string, rollen: string, gruppe = 'fachlich', aktiv = true, ohneMenue = false, manifestZusatz: Record<string, unknown> = {}): Promise<void> {
  const text = navBlockText(kennung, art, rollen);
  const geprueft = modulBlockAusText(text);
  if (!geprueft.ok) {
    throw new Error(geprueft.grund);
  }
  const manifest = { ...manifestAusBlock(geprueft.block), gruppe: { kennung: gruppe, name: gruppe }, ...(ohneMenue ? { menue: [] } : {}), ...manifestZusatz };
  await pool.query(
    `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit)
     VALUES ($1, 1, $2::jsonb, $3::jsonb, $4, $5, 'test', $6, CASE WHEN $6 THEN now() END)`,
    [kennung, JSON.stringify(geprueft.block), JSON.stringify(manifest), text, pruefsummeBerechnen(text), aktiv],
  );
}

/** Die View der Dashboard-Tests (COPI-259): genug für Liste, Übersicht und Katalogprüfung. */
export const DASHBOARD_TEST_VIEW = `CREATE OR REPLACE VIEW cockpit.v_modul_dash_test AS
  SELECT '1'::text AS id, 'Kühlhaus'::text AS titel, 'gelb'::text AS status, now() AS aktualisiert_am, 'Temperatur steigt'::text AS text`;

/**
 * Ein Modul mit `uebersicht:` für die Dashboard-Tests (COPI-259), direkt in die Registry geschrieben. Ohne `manifestView`
 * eine Bestandszeile (Widget `<kennung>.uebersicht`), mit ihr ein Manifest mit dem einen Widget `<kennung>.zahlen` über
 * diese View. Die Views legt der Test an (`DASHBOARD_TEST_VIEW`).
 */
export async function dashboardModulEinfuegen(pool: pg.Pool, kennung: string, art: 'fach' | 'betrieb', rollen: string, manifestView?: string | { readonly view: string; readonly konto?: string; readonly verweis?: string }, angeheftet = false): Promise<void> {
  const text = [
    `kennung: ${kennung}`,
    `art: ${art}`,
    `menuename: "Modul ${kennung}"`,
    'ansicht: liste-detail',
    'view: v_modul_dash_test',
    'spalten:',
    '  - { name: titel, label: "Titel" }',
    '  - { name: text, label: "Text" }',
    `rollen: [${rollen}]`,
    'eingriffe: []',
    ...(angeheftet ? ['navigation: haupt'] : []),
    'uebersicht:',
    `  titel: "Übersicht ${kennung}"`,
    '  kurztext: text',
    '',
  ].join('\n');
  const geprueft = modulBlockAusText(text);
  if (!geprueft.ok) {
    throw new Error(geprueft.grund);
  }
  const manifest =
    manifestView === undefined
      ? null
      : JSON.stringify({ ...manifestAusBlock(geprueft.block), version: '1.0.0', widgets: [{ kennung: 'zahlen', titel: `Zahlen ${kennung}`, groessen: { min: '1x1', standard: '1x1' }, quelle: typeof manifestView === 'string' ? { view: manifestView } : manifestView }] });
  await pool.query(
    `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit)
     VALUES ($1, 1, $2::jsonb, $3::jsonb, $4, $5, 'test', true, now())`,
    [kennung, JSON.stringify(geprueft.block), manifest, text, pruefsummeBerechnen(text)],
  );
}

/** Räumt die Ereignisse ab (COPI-259, Migration 0068): erst die Zustellungen, dann die Ereignisse, die auf Konten verweisen. */
export async function ereignisseAbraeumen(db: Pick<pg.Pool, 'query'>): Promise<void> {
  await db.query('DELETE FROM cockpit.ereignis_zustellung');
  await db.query('DELETE FROM cockpit.ereignis');
}

/** Räumt die Kanäle der Instanz ab (COPI-259, Migration 0069): erst Wege und Regeln, dann die Kanäle, die auf Konten verweisen. */
export async function kanaeleAbraeumen(db: Pick<pg.Pool, 'query'>): Promise<void> {
  for (const tabelle of ['konto_weg', 'ereignis_regel', 'ereignis_kanal']) {
    await db.query(`DELETE FROM cockpit.${tabelle}`);
  }
}

/** Räumt die Dashboards ab (COPI-259, Migration 0063): Startwahlen, Widgets, Freigaben, dann die Dashboards selbst. */
export async function dashboardsAbraeumen(db: Pick<pg.Pool, 'query'>): Promise<void> {
  for (const tabelle of ['start_dashboard', 'dashboard_widget', 'dashboard_teilen', 'dashboard']) {
    await db.query(`DELETE FROM cockpit.${tabelle}`);
  }
}

/** Räumt alle Betreuer-Zugriffe ab, auch die per Server-Kommando gesetzten (ohne `gesetzt_von`), die `kontenLoeschen` stehen lässt. */
export async function betreuerZugriffeAbraeumen(pool: pg.Pool): Promise<void> {
  await pool.query('DELETE FROM cockpit.modul_betreuer_zugriff');
}

/**
 * Stellt nach einer Übergabe im Test die Betreuung wieder her: `weitere` wieder weitere Betreuer-Person, `haupt` wieder
 * Hauptbetreuer (mit der Übergabe-Ausnahme `cockpit.betreuer_aenderung`, wie die Übergabe selbst; erst herab, dann hinauf).
 */
export async function betreuungZuruecksetzen(pool: pg.Pool, haupt: string, weitere: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('cockpit.betreuer_aenderung', 'ja', true)");
    await client.query(`UPDATE cockpit."user" SET rolle = 'betreuer', betreuer_art = 'weitere' WHERE id = $1`, [weitere]);
    await client.query(`UPDATE cockpit."user" SET rolle = 'betreuer', betreuer_art = 'haupt' WHERE id = $1`, [haupt]);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

/**
 * Das Modul `wissen` mit Manifest (COPI-260, Task 4): eine Liste+Detail-Seite auf `v_modul_test_<view>`, die der Test selbst
 * anlegt, das Recht `ideen_entscheiden` und die Ereignisarten `idee-neu` (achtung), `konflikt` (stoerung, nur mit dem Recht)
 * und `notiz` (info). Wirft, wenn das Einspielen scheitert.
 */
export async function wissenModulEinspielen(pool: pg.Pool, view: string): Promise<void> {
  const manifest = {
    manifest: 1,
    kennung: 'wissen',
    name: 'Wissen',
    version: '1.0.0',
    lizenz: 'Apache-2.0',
    herausgeber: 'Beispiel',
    kern: '>=1.0.0',
    gruppe: { kennung: 'module', name: 'Module' },
    menue: [{ kennung: 'start', text: 'Wissen', pfad: '/module/wissen' }],
    widgets: [],
    einstellungen: [],
    rechte: [{ kennung: 'ideen_entscheiden', name: 'Ideen entscheiden', beschreibung: 'Darf über Ideen entscheiden' }],
    agenten: [],
    ereignisse: [
      { kennung: 'idee-neu', name: 'Neue Idee', schwere: 'achtung' },
      { kennung: 'konflikt', name: 'Konflikt im Abgleich', schwere: 'stoerung', recht: 'ideen_entscheiden' },
      { kennung: 'notiz', name: 'Notiz', schwere: 'info' },
    ],
    ansicht: {
      kennung: 'wissen',
      menuename: 'Wissen',
      ansicht: 'liste-detail',
      view,
      spalten: [{ name: 'titel', label: 'Titel' }],
      rollen: ['betriebs_admin', 'betrieb_mitarbeiter'],
      eingriffe: [],
    },
  };
  const geprueft = manifestPruefen(manifest);
  if (!geprueft.ok) {
    throw new Error(geprueft.grund);
  }
  const eingespielt = await modulEinspielen(pool, { rohtext: yamlText(manifest), manifest: geprueft.manifest, akteur: 'konsole' });
  if (!eingespielt.ok) {
    throw new Error(eingespielt.grund);
  }
}

/**
 * Wartet, bis genau `anzahl` Verbindungen dieser Testdatenbank an einer Sperre hängen (`pg_stat_activity`): der Nachweis für
 * Gleichzeitigkeit, ohne auf Zeit zu warten. Wirft, wenn es nach 5 Sekunden nicht so weit ist.
 */
export async function bisWartend(db: Pick<pg.Pool, 'query'>, anzahl: number): Promise<void> {
  const wartende = async (): Promise<number> =>
    (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0]?.n ?? 0;
  for (let versuch = 0; versuch < 500 && (await wartende()) < anzahl; versuch += 1) {
    await new Promise((weiter) => setTimeout(weiter, 10));
  }
  const stand = await wartende();
  if (stand !== anzahl) {
    throw new Error(`Erwartet ${String(anzahl)} wartende Verbindungen, gezählt ${String(stand)}.`);
  }
}

/**
 * Ein aktiviertes Konto mit Passwort, direkt in der Datenbank und ohne Sitzung. `faktor: false` ist ein gesperrtes: aktiv
 * gewesen, jetzt ohne zweiten Faktor.
 */
export async function kontoOhneSitzung(db: Pick<pg.Pool, 'query'>, id: string, rolle: string, faktor = true): Promise<void> {
  await db.query(
    `INSERT INTO cockpit."user" (id, name, email, "emailVerified", "createdAt", "updatedAt", rolle, aktiviert_am, "twoFactorEnabled")
     VALUES ($1, $1, $1 || '@example.org', true, now(), now(), $2, now(), $3)`,
    [id, rolle, faktor],
  );
  await db.query(
    `INSERT INTO cockpit.account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
     VALUES ($1 || '-konto', $1, 'credential', $1, 'altes-passwort', now(), now())`,
    [id],
  );
}
