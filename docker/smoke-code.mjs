/**
 * Helfer für `smoke-code.sh` (COPI-261), läuft im Image neben dem Cockpit und schreibt als Installer in das gemeinsame Volume. Bedient
 * wird das Cockpit über seine Seiten, mit einer Sitzung, wie Better Auth sie anlegt. Die Pakete gelten als fremde Quelle und sind
 * nur über `COCKPIT_FREMDER_CODE` erlaubt.
 */
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { erzeugeAuth, SITZUNGS_COOKIE_NAME } from './dist/auth/konfiguration.js';
import { freigabeModusSetzen } from './dist/status/freigabe-modus.js';
import { bis, mitInstaller, paket } from './smoke-hilfen.mjs';

const { DATABASE_URL, COCKPIT_FREMDER_CODE, COCKPIT_MODULVERZEICHNIS, BETTER_AUTH_SECRET, SMOKE_COCKPIT } = process.env;
const KONTO = 'smoke-konto';
const MODULE = '/verwaltung/system/module';
const SEITEN = '/module/smokecode/seiten';
const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 2 });

const einstieg = (version) => `export default { routen: [
  { methode: 'GET', pfad: '/', bearbeiten: async (_anfrage, kern) => ({
    art: 'seite', titel: 'Smoke-Code', ansicht: 'liste',
    daten: { version: '${version}', zeilen: (await kern.db.query('SELECT titel FROM smoke_daten.zeile ORDER BY id')).rows },
  }) },
  { methode: 'POST', pfad: '/neu', recht: 'pflegen', bearbeiten: async (anfrage, kern) => {
    await kern.db.query('INSERT INTO smoke_daten.zeile (id, titel) VALUES ($1, $2)', [String(Date.now()), anfrage.formular.titel]);
    return { art: 'weiter', pfad: '/' };
  } },
] };`;

function codePaket(version, index) {
  return paket({
    kennung: 'smokecode',
    name: 'Smoke-Code',
    schema: 'smoke_daten',
    version,
    zusatz: {
      menue: [{ kennung: 'liste', text: 'Smoke-Code-Menü', pfad: SEITEN }],
      rechte: [{ kennung: 'pflegen', name: 'Pflegen', beschreibung: 'Zeilen anlegen.' }],
      code: { api: 1, einstieg: 'code/index.mjs', ansichten: 'code/ansichten' },
    },
    dateien: {
      'sql/rechte.sql': 'GRANT USAGE ON SCHEMA smoke_daten TO smoke_daten_code;\nGRANT SELECT, INSERT ON smoke_daten.zeile TO smoke_daten_code;',
      'code/index.mjs': index,
      'code/ansichten/liste.eta': `<p>Code-Version <%= it.version %></p>
<ul><% for (const zeile of it.zeilen) { %><li><%= zeile.titel %></li><% } %></ul>
<form method="post" action="<%= it.pfad('/neu') %>"><%~ it.formular('/neu') %><input name="titel" /><button type="submit">Anlegen</button></form>`,
    },
  });
}

const PAKETE = [
  codePaket('1.0.0', einstieg('1.0.0')),
  codePaket('1.1.0', `throw new Error('absichtlich kaputt');`),
  paket({ kennung: 'smokeliste', name: 'Smoke-Liste', schema: 'smoke_liste' }),
];

/** Ein Betriebs-Admin mit zweitem Faktor und frischer Sitzung; gibt seine Cookie-Zeile zurück. */
async function anmelden() {
  await pool.query(
    `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle, "twoFactorEnabled") VALUES ($1, 'Smoke', 'smoke@example.org', true, 'betriebs_admin', true)`,
    [KONTO],
  );
  const auth = erzeugeAuth({ databaseUrl: DATABASE_URL, basisUrl: 'https://cockpit.example', secret: BETTER_AUTH_SECRET, pool });
  const { token } = await (await auth.$context).internalAdapter.createSession(KONTO, false);
  const signatur = createHmac('sha256', BETTER_AUTH_SECRET).update(token).digest('base64');
  return `${SITZUNGS_COOKIE_NAME}=${encodeURIComponent(`${token}.${signatur}`)}`;
}

let cookie = '';

async function anfragen(pfad, felder) {
  const kopf = { cookie, origin: SMOKE_COCKPIT };
  const antwort = await fetch(`${SMOKE_COCKPIT}${pfad}`, { redirect: 'manual', headers: kopf, ...(felder === undefined ? {} : { method: 'POST', body: new URLSearchParams(felder) }) });
  return { status: antwort.status, ort: antwort.headers.get('location') ?? '', html: await antwort.text() };
}

function pruefen(bedingung, was) {
  if (!bedingung) {
    throw new Error(was);
  }
}

/** Die versteckten Felder des Formulars, dessen `action` so endet. */
function felderAus(html, action) {
  const formular = html.split('<form').find((teil) => teil.includes(`${action}"`))?.split('</form>')[0] ?? '';
  return Object.fromEntries([...formular.matchAll(/<input type="hidden" name="([a-z_]+)" value="([^"]*)"/g)].map((treffer) => [treffer[1], treffer[2]]));
}

/** Ein neuer Stand hieße Neustart: Der Aufseher erkennt ihn erst nach etwa zwei Sekunden, die Datei sofort. */
async function standUndStarts() {
  const { anzahl } = (await pool.query('SELECT count(*)::int AS anzahl FROM cockpit.modul_code_meldung WHERE kennung IS NULL')).rows[0];
  return `${await readFile(`${COCKPIT_MODULVERZEICHNIS}/stand.json`, 'utf8')} ${anzahl}`;
}
const antraege = async () => (await pool.query('SELECT count(*)::int AS anzahl FROM cockpit.eingriff')).rows[0].anzahl;

/** Der Weg über die Oberfläche: hinzufügen, prüfen lassen, bestätigen. Gibt den Antrag nach seinem Ende zurück. */
async function installieren({ manifest }, erwartet) {
  const angefragt = await anfragen(`${MODULE}/hinzufuegen`, { quelle: manifest.quelle, version: manifest.version });
  pruefen(angefragt.status === 303, `Prüfung nicht angefragt (${angefragt.status})`);
  const pruefung = angefragt.ort.split('/').at(-1);
  await bis(pool, 'SELECT status, grund FROM cockpit.modul_pruefung WHERE id = $1', [pruefung], 'geprueft');
  const seite = (await anfragen(angefragt.ort)).html;
  if (manifest.code !== undefined) {
    pruefen(seite.includes('Dieses Modul bringt eigenen Code aus einer fremden Quelle mit.'), 'die Warnung vor fremdem Code fehlt');
    const vorher = await antraege();
    const ohne = await anfragen(`${angefragt.ort}/installieren`, felderAus(seite, '/installieren'));
    pruefen(ohne.status === 400 && (await antraege()) === vorher, 'ohne Häkchen wurde beantragt');
  }
  const antwort = await anfragen(`${angefragt.ort}/installieren`, { ...felderAus(seite, '/installieren'), vertraut: 'ja' });
  pruefen(antwort.status === 303, `Antrag nicht gestellt (${antwort.status})`);
  return bis(pool, 'SELECT status, fehler_grund AS grund FROM cockpit.eingriff WHERE pruefung_id = $1', [pruefung], erwartet, 90);
}

async function schritt(name, arbeit) {
  const beginn = Date.now();
  await arbeit();
  console.log(`OK ${name} (${((Date.now() - beginn) / 1000).toFixed(1)} s)`);
}

cookie = await anmelden();
await freigabeModusSetzen(pool, { bereich: 'module', modus: 'direkt', konto: KONTO });
await mitInstaller(PAKETE, { fremderCode: COCKPIT_FREMDER_CODE.split(','), modulverzeichnis: COCKPIT_MODULVERZEICHNIS }, async () => {
  const [gut, kaputt, deklarativ] = PAKETE;

  await schritt('Der Installer schreibt den leeren Stand, das Cockpit meldet ihn', () =>
    bis(pool, `SELECT 'bereit' AS status FROM cockpit.modul_code_meldung WHERE kennung IS NULL AND stand_nummer <> '' LIMIT 1`, [], 'bereit'),
  );

  await schritt('Ein Modul mit Code wird installiert, nur mit Häkchen', () => installieren(gut, 'erledigt'));

  await schritt('Seite, Menü und Formular arbeiten angemeldet', async () => {
    const seite = await anfragen(SEITEN);
    pruefen(seite.status === 200 && seite.html.includes('Code-Version 1.0.0') && seite.html.includes('Aus dem Paket'), `die Seite antwortet nicht (${seite.status})`);
    pruefen(seite.html.includes('Smoke-Code-Menü'), 'der Menüeintrag fehlt');
    const gesendet = await anfragen(`${SEITEN}/neu`, { ...felderAus(seite.html, `${SEITEN}/neu`), titel: 'Aus dem Formular' });
    pruefen(gesendet.status === 303, `das Formular wurde nicht angenommen (${gesendet.status})`);
    pruefen((await anfragen(SEITEN)).html.includes('Aus dem Formular'), 'die neue Zeile fehlt');
    pruefen((await anfragen(MODULE)).html.includes('Code läuft'), 'die Modulliste sagt nicht „Code läuft“');
  });

  await schritt('Eine kaputte Version wird zurückgenommen, die vorige antwortet', async () => {
    const antrag = await installieren(kaputt, 'fehlgeschlagen');
    console.log(`   Grund: ${antrag.grund}`);
    pruefen(!antrag.grund.includes('absichtlich'), 'der Grund trägt den Text der Ausnahme');
    const seite = await anfragen(SEITEN);
    pruefen(seite.status === 200 && seite.html.includes('Code-Version 1.0.0') && seite.html.includes('Aus dem Formular'), `die vorige Version antwortet nicht (${seite.status})`);
  });

  await schritt('Ein Modul ohne Code wird ohne Neustart installiert', async () => {
    const vorher = await standUndStarts();
    await installieren(deklarativ, 'erledigt');
    pruefen((await anfragen('/module/smokeliste')).status === 200, 'die Liste antwortet nicht');
    pruefen((await standUndStarts()) === vorher, 'der Stand wurde umgeschaltet oder das Cockpit ist neu gestartet');
  });
});
await pool.end();
