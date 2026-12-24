/**
 * Die Reiter „Module" und „Agenten" von Verwaltung → System → Updates (COPI-261).
 *
 *   * **Module:** je Paket installierte und neueste Version mit „Update prüfen" (`module_installieren`, POSTs in
 *     `verwaltung-module.ts`), dazu die offenen Installationen; darunter die Module aus agent-blueprints mit ihren Anträgen und
 *     der Freigabemodus für Module wie bisher (Betreuersicht).
 *   * **Agenten:** das gemeldete Inventar und die Agenten der Module mit ihrer letzten Meldung; nur Anzeige (`technik_sehen`).
 *
 * Wer welchen Reiter sieht, prüft der Aufrufer (`updates-leiste.ts`). Das Cockpit holt dafür nichts aus dem Netz.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { hatRecht, type Zugang } from '../../auth/berechtigung.js';
import { installerZustand } from '../../installer/installer-speicher.js';
import { paketStaendeLesen } from '../../installer/quelle-stand-speicher.js';
import { gebundeneZugaenge } from '../../intern/token-speicher.js';
import { agentenPruefliste } from '../../module/agenten-pruefliste.js';
import { INSTALLATION_STATUS_TEXT } from '../../module/installation-ansicht.js';
import { aktiveModuleNachsichtig, type AktivesModul } from '../../module/modul-speicher.js';
import { agentenAnsicht } from '../../status/agenten.js';
import { agentenLesen } from '../../status/agenten-speicher.js';
import { installationenLesen, istOffen } from '../../status/modul-installation-speicher.js';
import { paketKarte } from '../../status/modul-updates.js';
import { modulUpdateOffen } from '../../status/update-hinweis.js';
import { betreuerVersionenLesen } from '../../status/versionen-speicher.js';
import { betreuerVersionen } from '../../status/versionen.js';
import { WARTUNGSFENSTER_STANDARD } from '../../status/wartungsfenster.js';
import { navigationFuerZugang } from '../navigation.js';
import { ansichtVon, freigabeAbschnitt, ohneUpdateWaehrendInstallation, seiteSenden, type EinstellungenAbhaengigkeiten, type UpdatesRueckmeldung } from './einstellungen.js';
import { updatesLeiste, UPDATES_AGENTEN_PFAD, UPDATES_MODULE_PFAD, type UpdatesReiter } from './updates-leiste.js';

type Abhaengigkeiten = Pick<EinstellungenAbhaengigkeiten, 'pool' | 'jetzt' | 'wartungsfenster'>;

/** Die aktiven Module, auch wenn eine Zeile kaputt ist; die kaputten stehen einmal je Anfrage mit ihrer Kennung im Log. */
export async function moduleLesen(reply: FastifyReply, pool: pg.Pool) {
  const gelesen = await aktiveModuleNachsichtig(pool);
  if (gelesen.ungueltig.length > 0) {
    reply.log.warn({ module: gelesen.ungueltig }, 'Ungültiges Modul-Manifest');
  }
  return gelesen;
}

/** Was beide Reiter um ihren Inhalt herum brauchen: Titel, Navigation und die Leiste. */
async function rahmen(zugang: Zugang, abhaengigkeiten: Abhaengigkeiten, reiter: UpdatesReiter, pfad: string) {
  const { pool, jetzt } = abhaengigkeiten;
  const modulUpdate = pool !== undefined && (await modulUpdateOffen(pool, zugang, jetzt()));
  return { titel: 'Updates', nav: navigationFuerZugang('verwaltung', zugang, pfad), ansicht: ansichtVon(zugang), reiter: updatesLeiste(zugang, reiter, modulUpdate) };
}

/** Die Pakete mit dem Stand ihrer Suche und die offenen Installationen; nur mit `module_installieren`. */
async function paketAbschnitt(zugang: Zugang, pool: pg.Pool, module: readonly AktivesModul[], jetzt: Date) {
  if (!hatRecht(zugang, 'module_installieren')) {
    return undefined;
  }
  const [installer, staende, installationen] = await Promise.all([installerZustand(pool, jetzt), paketStaendeLesen(pool), installationenLesen(pool)]);
  const namen = new Map(module.map((modul) => [modul.kennung, modul.manifest?.name ?? modul.kennung]));
  return {
    installer,
    karten: staende.map((stand) => paketKarte(stand, namen.get(stand.kennung) ?? stand.kennung, installer, jetzt)),
    installationen: installationen.filter(istOffen).map((eine) => ({ ...eine, stand: INSTALLATION_STATUS_TEXT[eine.status] })),
  };
}

/** Die Module aus agent-blueprints wie bisher (nur Betreuersicht); Pakete stehen oben, wenn das Konto sie sieht. */
async function modulKarten(zugang: Zugang, abhaengigkeiten: Abhaengigkeiten & { readonly pool: pg.Pool }, pakete: Awaited<ReturnType<typeof paketAbschnitt>>) {
  if (!hatRecht(zugang, 'technik_sehen')) {
    return [];
  }
  const { pool, jetzt, wartungsfenster = WARTUNGSFENSTER_STANDARD } = abhaengigkeiten;
  const versionen = betreuerVersionen(await betreuerVersionenLesen(pool, jetzt(), wartungsfenster), jetzt());
  const oben = new Set(pakete?.karten.map((karte) => karte.kennung));
  return ohneUpdateWaehrendInstallation(versionen, (await installationenLesen(pool)).filter(istOffen)).module.filter((modul) => !oben.has(modul.kennung));
}

export async function moduleReiterSenden(
  app: FastifyInstance,
  reply: FastifyReply,
  zugang: Zugang | undefined,
  abhaengigkeiten: Abhaengigkeiten,
  rueckmeldung: UpdatesRueckmeldung = {},
  status = 200,
): Promise<void> {
  const { pool, jetzt, wartungsfenster = WARTUNGSFENSTER_STANDARD } = abhaengigkeiten;
  if (zugang === undefined || pool === undefined) {
    return;
  }
  // Die Namen darin nutzt nur `paketAbschnitt`, nach seiner Prüfung von `module_installieren`.
  const { module: aktive, ungueltig } = await moduleLesen(reply, pool);
  const pakete = await paketAbschnitt(zugang, pool, aktive, jetzt());
  const module = await modulKarten(zugang, { ...abhaengigkeiten, pool }, pakete);
  // Ein kaputtes Modul sagt es an seiner Karte (Paket oder Blueprint), alle anderen stehen für sich.
  const karten = new Set([...(pakete?.karten ?? []), ...module].map((karte) => karte.kennung));
  const beantragen = hatRecht(zugang, 'technik_sehen') && hatRecht(zugang, 'update_beantragen');
  // Eine Rückmeldung ohne Karte (auch zu einem Modul, das hier keine hat) steht oben.
  const anKarte = module.some((modul) => modul.kennung === rueckmeldung.modul);
  await seiteSenden(
    app,
    reply,
    'verwaltung-system-updates-module.eta',
    {
      ...(await rahmen(zugang, abhaengigkeiten, 'module', UPDATES_MODULE_PFAD)),
      sucheHinweis: rueckmeldung.sucheHinweis,
      hinweis: anKarte ? undefined : rueckmeldung.hinweis,
      fehler: anKarte ? undefined : rueckmeldung.fehler,
      pakete,
      module,
      ungueltig: ungueltig.filter((kennung) => !karten.has(kennung)),
      kaputt: new Set(ungueltig),
      antrag: beantragen ? { ...rueckmeldung, moeglich: true, modulSeite: hatRecht(zugang, 'module_installieren') } : { moeglich: false },
      freigabe: await freigabeAbschnitt(pool, beantragen, jetzt(), rueckmeldung.freigabeHinweis, wartungsfenster, 'module'),
    },
    status,
  );
}

/** Je aktivem Modul mit Agenten deren Verbindung, wie die Prüfliste unter „Einrichten" sie nennt. */
async function modulAgenten(pool: pg.Pool, aktive: readonly AktivesModul[], jetzt: Date) {
  const mitAgenten = aktive.flatMap(({ kennung, manifest }) => (manifest !== undefined && manifest.agenten.length > 0 ? [{ kennung, manifest }] : []));
  return Promise.all(
    mitAgenten.map(async ({ kennung, manifest }) => ({
      name: manifest.name,
      agenten: agentenPruefliste(manifest, { zugaenge: await gebundeneZugaenge(pool, kennung), vorhanden: new Set(), jetzt }).agenten,
    })),
  );
}

export async function agentenReiterSenden(app: FastifyInstance, reply: FastifyReply, zugang: Zugang | undefined, abhaengigkeiten: Abhaengigkeiten): Promise<void> {
  const { pool, jetzt } = abhaengigkeiten;
  if (zugang === undefined || pool === undefined) {
    return;
  }
  const { module: aktive, ungueltig } = await moduleLesen(reply, pool);
  await seiteSenden(
    app,
    reply,
    'verwaltung-system-updates-agenten.eta',
    {
      ...(await rahmen(zugang, abhaengigkeiten, 'agenten', UPDATES_AGENTEN_PFAD)),
      inventar: agentenAnsicht(await agentenLesen(pool), 'betreuer', jetzt()),
      module: await modulAgenten(pool, aktive, jetzt()),
      ungueltig,
    },
    200,
  );
}
