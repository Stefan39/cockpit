/**
 * Abrufen für den Installer (COPI-261): Weiterleitungen folgt er selbst, damit jedes Ziel geprüft wird und der Kopf je Adresse neu
 * entsteht, und jede Antwort wird nur bis zu ihrer Grenze gelesen. Wohin es geht und was mitgeht, sagt die `Gegenstelle`. Keine
 * Meldung enthält Text aus einer Antwort oder aus einer Ausnahme von `fetch`.
 */

const ANTWORT_HOECHSTENS = 1024 * 1024;
const WEITERLEITUNGEN_HOECHSTENS = 3;
/** So viele Tags dürfen aufeinander zeigen, bis ein Commit kommen muss. */
const TAGS_HOECHSTENS = 5;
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

export function spaeter(meldung: string): PaketFehler {
  return new PaketFehler('spaeter', `${meldung} Bitte später erneut versuchen.`);
}

export interface Netz {
  readonly holen: typeof fetch;
  readonly signal: AbortSignal;
}

/** Ein Server, von dem der Installer Pakete holt. */
export interface Gegenstelle {
  /** Für Meldungen: „GitHub“ oder „Die private Quelle“. */
  readonly name: string;
  /** Für Meldungen: „von GitHub“ oder „der privaten Quelle“. */
  readonly von: string;
  /** Nur diese Hosts, nur über https, ohne Port und Zugangsdaten; auch als Ziel einer Weiterleitung. */
  readonly hosts: readonly string[];
  kopf(adresse: URL): Record<string, string>;
  /** Der Fehler zu einer Antwort, die nicht in Ordnung ist. */
  fehler(antwort: Response): PaketFehler;
}

/** Ein Repo auf einer Gegenstelle. */
export interface PaketQuelle {
  /** Die Namen aller Tags, die mit `v` beginnen. */
  tags(netz: Netz): Promise<string[]>;
  commit(netz: Netz, tag: string): Promise<string>;
  /** Das `tar.gz` genau dieses Commits. */
  archiv(netz: Netz, commit: string): Promise<Buffer>;
}

/** Bricht das Lesen ab. Scheitert das, bleibt der Grund für den Abbruch der, der zählt. */
export async function verwerfen(strom: { cancel(): Promise<void> } | null): Promise<void> {
  await strom?.cancel().catch(() => undefined);
}

function nichtErreichbar({ name }: Gegenstelle): PaketFehler {
  return spaeter(`${name} ist nicht erreichbar oder antwortet nicht rechtzeitig.`);
}

function zielPruefen(gegenstelle: Gegenstelle, ziel: string, von?: URL): URL {
  const adresse = URL.canParse(ziel, von) ? new URL(ziel, von) : undefined;
  if (adresse?.protocol !== 'https:' || !gegenstelle.hosts.includes(adresse.hostname) || adresse.port !== '' || adresse.username !== '' || adresse.password !== '') {
    throw abgelehnt(`${gegenstelle.name} leitet auf eine nicht erlaubte Adresse weiter.`);
  }
  return adresse;
}

/** Folgt Weiterleitungen selbst, damit jedes Ziel geprüft wird. */
export async function abrufen(netz: Netz, gegenstelle: Gegenstelle, url: string): Promise<Response> {
  let adresse = zielPruefen(gegenstelle, url);
  for (let schritt = 0; schritt <= WEITERLEITUNGEN_HOECHSTENS; schritt += 1) {
    let antwort: Response;
    try {
      antwort = await netz.holen(adresse.href, { headers: gegenstelle.kopf(adresse), redirect: 'manual', signal: netz.signal });
    } catch {
      // Die Ausnahme wird nicht mitgereicht: ihre Meldung kann den Kopf wiederholen.
      throw nichtErreichbar(gegenstelle);
    }
    const ziel = antwort.headers.get('location');
    if (antwort.status < 300 || antwort.status >= 400 || ziel === null) {
      return antwort;
    }
    await verwerfen(antwort.body);
    adresse = zielPruefen(gegenstelle, ziel, adresse);
  }
  throw abgelehnt(`${gegenstelle.name} leitet zu oft weiter.`);
}

/** Liest den Körper und bricht ab, sobald er die Grenze überschreitet. */
async function inhaltLesen(gegenstelle: Gegenstelle, antwort: Response, grenze: number, zuGross: string): Promise<Buffer> {
  const leser = antwort.body?.getReader();
  const teile: Uint8Array[] = [];
  let laenge = 0;
  while (leser !== undefined) {
    const stueck = await leser.read().catch(() => {
      throw nichtErreichbar(gegenstelle);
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

/** Der Inhalt einer Antwort, die in Ordnung ist, höchstens `grenze` Bytes. */
export async function dateiHolen(netz: Netz, gegenstelle: Gegenstelle, url: string, grenze: number, zuGross: string): Promise<Buffer> {
  const antwort = await abrufen(netz, gegenstelle, url);
  if (!antwort.ok) {
    await verwerfen(antwort.body);
    throw gegenstelle.fehler(antwort);
  }
  return inhaltLesen(gegenstelle, antwort, grenze, zuGross);
}

/** Die JSON-Antwort der API; `undefined` bei 404. */
export async function apiLesen(netz: Netz, gegenstelle: Gegenstelle, url: string): Promise<unknown> {
  const antwort = await abrufen(netz, gegenstelle, url);
  if (antwort.status === 404) {
    await verwerfen(antwort.body);
    return undefined;
  }
  if (!antwort.ok) {
    await verwerfen(antwort.body);
    throw gegenstelle.fehler(antwort);
  }
  const text = (await inhaltLesen(gegenstelle, antwort, ANTWORT_HOECHSTENS, `Die Antwort ${gegenstelle.von} ist zu groß.`)).toString('utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw spaeter(`Die Antwort ${gegenstelle.von} ist nicht lesbar.`);
  }
}

// Git-Refs: GitHub und Forgejo antworten hier in derselben Form.

/** Die Tag-Namen aus einer Liste von Refs. */
export function tagNamen(gegenstelle: Gegenstelle, refs: unknown): string[] {
  if (!Array.isArray(refs)) {
    throw spaeter(`Die Antwort ${gegenstelle.von} ist nicht lesbar.`);
  }
  return refs.flatMap((eintrag: unknown) => {
    const ref = (eintrag as { ref?: unknown } | null)?.ref;
    return typeof ref === 'string' && ref.startsWith(TAG_REF) ? [ref.slice(TAG_REF.length)] : [];
  });
}

/** Worauf ein Ref oder ein Tag-Objekt zeigt. */
function zeigtAuf(daten: unknown): { readonly type: unknown; readonly sha: string } | undefined {
  const ziel = (daten as { object?: { type?: unknown; sha?: unknown } } | null | undefined)?.object;
  return typeof ziel?.sha === 'string' && /^[0-9a-f]{40}$/.test(ziel.sha) ? { type: ziel.type, sha: ziel.sha } : undefined;
}

/** Vom Ref über annotierte Tags bis zum Commit. */
export async function commitFolgen(ref: unknown, tag: string, tagObjekt: (sha: string) => Promise<unknown>): Promise<string> {
  let daten = ref;
  for (let stufe = 0; stufe < TAGS_HOECHSTENS; stufe += 1) {
    const ziel = zeigtAuf(daten);
    if (ziel?.type === 'commit') {
      return ziel.sha;
    }
    if (ziel?.type !== 'tag') {
      break;
    }
    daten = await tagObjekt(ziel.sha);
  }
  throw abgelehnt(`Der Tag ${tag} zeigt auf keinen Commit.`);
}
