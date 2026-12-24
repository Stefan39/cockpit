/**
 * Der Zugriff auf GitHub (COPI-261): nur zwei Hosts, ohne Token und ohne Angaben zur Instanz. Weiterleitungen folgt der Installer
 * selbst, damit jedes Ziel geprüft wird, und jede Antwort wird nur bis zu ihrer Grenze gelesen. Keine Meldung enthält Text aus einer
 * Antwort.
 */
import type { Quelle } from './quelle.js';

export const API = 'https://api.github.com';
export const ARCHIV = 'https://codeload.github.com';
const ERLAUBTE_HOSTS: readonly string[] = [new URL(API).hostname, new URL(ARCHIV).hostname];
/** Kein Token, keine Angaben zur Instanz. */
const KOPF = { 'user-agent': 'cockpit-installer' };

const ANTWORT_HOECHSTENS = 1024 * 1024;
const WEITERLEITUNGEN_HOECHSTENS = 3;
/** Die Suche nach Versionen wartet kürzer als ein Paket: währenddessen beginnt keine Installation. */
const TAGS_ZEIT_MS = 10_000;
const TAG_REF = 'refs/tags/';

/** `abgelehnt`: das Paket oder die Angabe passt nicht. `spaeter`: derselbe Versuch kann später gelingen. */
export type PaketFehlerArt = 'abgelehnt' | 'spaeter';

export class PaketFehler extends Error {
  readonly art: PaketFehlerArt;

  constructor(art: PaketFehlerArt, meldung: string) {
    super(meldung);
    this.name = 'PaketFehler';
    this.art = art;
  }
}

export function abgelehnt(meldung: string): PaketFehler {
  return new PaketFehler('abgelehnt', meldung);
}

function spaeter(meldung: string): PaketFehler {
  return new PaketFehler('spaeter', `${meldung} Bitte später erneut versuchen.`);
}

const NICHT_ERREICHBAR = 'GitHub ist nicht erreichbar oder antwortet nicht rechtzeitig.';

export interface Netz {
  readonly holen: typeof fetch;
  readonly signal: AbortSignal;
}

/** Bricht das Lesen ab. Scheitert das, bleibt der Grund für den Abbruch der, der zählt. */
export async function verwerfen(strom: { cancel(): Promise<void> } | null): Promise<void> {
  await strom?.cancel().catch(() => undefined);
}

function zielPruefen(ziel: string, von: URL): URL {
  const adresse = URL.canParse(ziel, von) ? new URL(ziel, von) : undefined;
  if (adresse?.protocol !== 'https:' || !ERLAUBTE_HOSTS.includes(adresse.hostname) || adresse.port !== '' || adresse.username !== '' || adresse.password !== '') {
    throw abgelehnt('GitHub leitet auf eine nicht erlaubte Adresse weiter.');
  }
  return adresse;
}

/** Folgt Weiterleitungen selbst, damit jedes Ziel geprüft wird. */
export async function abrufen(netz: Netz, url: string): Promise<Response> {
  let adresse = new URL(url);
  for (let schritt = 0; schritt <= WEITERLEITUNGEN_HOECHSTENS; schritt += 1) {
    let antwort: Response;
    try {
      antwort = await netz.holen(adresse.href, { headers: KOPF, redirect: 'manual', signal: netz.signal });
    } catch {
      throw spaeter(NICHT_ERREICHBAR);
    }
    const ziel = antwort.headers.get('location');
    if (antwort.status < 300 || antwort.status >= 400 || ziel === null) {
      return antwort;
    }
    await verwerfen(antwort.body);
    adresse = zielPruefen(ziel, adresse);
  }
  throw abgelehnt('GitHub leitet zu oft weiter.');
}

export function statusFehler(antwort: Response): PaketFehler {
  const { status, headers } = antwort;
  if (status === 429 || (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')))) {
    return spaeter('GitHub begrenzt gerade die Zahl der Anfragen.');
  }
  return status >= 500 || status === 408 ? spaeter(`GitHub antwortet mit Status ${String(status)}.`) : abgelehnt(`GitHub antwortet mit Status ${String(status)}.`);
}

/** Liest den Körper und bricht ab, sobald er die Grenze überschreitet. */
export async function inhaltLesen(antwort: Response, grenze: number, zuGross: string): Promise<Buffer> {
  const leser = antwort.body?.getReader();
  const teile: Uint8Array[] = [];
  let laenge = 0;
  while (leser !== undefined) {
    const stueck = await leser.read().catch(() => {
      throw spaeter(NICHT_ERREICHBAR);
    });
    if (stueck.done) {
      break;
    }
    laenge += stueck.value.length;
    if (laenge > grenze) {
      await verwerfen(leser);
      throw abgelehnt(zuGross);
    }
    teile.push(stueck.value);
  }
  return Buffer.concat(teile);
}

/** Die JSON-Antwort der API; `undefined` bei 404. */
export async function apiLesen(netz: Netz, url: string): Promise<unknown> {
  const antwort = await abrufen(netz, url);
  if (antwort.status === 404) {
    await verwerfen(antwort.body);
    return undefined;
  }
  if (!antwort.ok) {
    await verwerfen(antwort.body);
    throw statusFehler(antwort);
  }
  const text = (await inhaltLesen(antwort, ANTWORT_HOECHSTENS, 'Die Antwort von GitHub ist zu groß.')).toString('utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw spaeter('Die Antwort von GitHub ist nicht lesbar.');
  }
}

/** Die Namen aller Tags, die mit `v` beginnen; wirft `PaketFehler`. Welche davon Versionen sind, sagt `neuesteVersion`. */
export async function tagsHolen(quelle: Quelle, holen: typeof fetch, zeitMs: number = TAGS_ZEIT_MS): Promise<string[]> {
  const netz: Netz = { holen, signal: AbortSignal.timeout(zeitMs) };
  const refs = await apiLesen(netz, `${API}/repos/${quelle.besitzer}/${quelle.repo}/git/matching-refs/tags/v`);
  if (refs === undefined) {
    throw abgelehnt(`Das Repo ${quelle.besitzer}/${quelle.repo} wurde nicht gefunden oder nicht öffentlich.`);
  }
  if (!Array.isArray(refs)) {
    throw spaeter('Die Antwort von GitHub ist nicht lesbar.');
  }
  return refs.flatMap((eintrag: unknown) => {
    const ref = (eintrag as { ref?: unknown } | null)?.ref;
    return typeof ref === 'string' && ref.startsWith(TAG_REF) ? [ref.slice(TAG_REF.length)] : [];
  });
}
