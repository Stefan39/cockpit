/**
 * Die Quelle eines Moduls (COPI-261): ein öffentliches Repo auf github.com oder ein Repo auf der einen privaten Quelle, die der
 * Server nennt (`COCKPIT_PRIVATE_QUELLE`), als `git+https://….git` (Feld `quelle` im Manifest) oder als die Adresse aus dem
 * Browser. Alles andere wird abgelehnt, auch Port, Zugangsdaten, Abfrage, Fragment und Unterpfad. Deshalb enge Ausdrücke statt
 * `new URL`, das vieles still zurechtbiegt.
 */
const ADRESSE = /^(?:git\+)?https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,104})$/;
const PRIVATE_ADRESSE = /^(?:git\+)?https:\/\/([A-Za-z0-9.-]{1,253})\/([A-Za-z0-9][A-Za-z0-9._-]{0,39})\/([A-Za-z0-9._-]{1,104})$/;
/** Ein Servername mit Punkt, dessen letzter Teil mit einem Buchstaben beginnt: keine IP-Adresse, kein Port, kein Pfad. */
const SERVER = /^https:\/\/((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)\/?$/;

/** Wessen Module als eigen gelten (G4): eine Herkunftsangabe, keine Signatur. */
const EIGENER_BESITZER = 'stefan39';

export interface Quelle {
  readonly art: 'github' | 'privat';
  readonly host: string;
  readonly besitzer: string;
  readonly repo: string;
  /** Private Quellen sind nie fremd: was von dort kommt, braucht ohnehin die Signatur des Herausgebers. */
  readonly fremd: boolean;
}

export type QuelleErgebnis = ({ readonly ok: true } & Quelle) | { readonly ok: false; readonly grund: string };

/** Der Servername zu `https://<server>`, wenn er als private Quelle taugt. */
function serverName(adresse: string): string | undefined {
  const host = SERVER.exec(adresse)?.[1]?.toLowerCase();
  return host === undefined || host === 'github.com' || host.endsWith('.github.com') ? undefined : host;
}

/** Der Host der privaten Quelle aus `COCKPIT_PRIVATE_QUELLE`; ohne Angabe keiner. Wirft, ohne den Wert zu nennen. */
export function privaterHostAus(roh: string | undefined): string | undefined {
  const wert = roh?.trim() ?? '';
  if (wert === '') {
    return undefined;
  }
  const host = serverName(wert);
  if (host === undefined) {
    throw new Error('COCKPIT_PRIVATE_QUELLE ist ungültig: erwartet https://<server> ohne Pfad, Port und Zugangsdaten, nicht github.com.');
  }
  return host;
}

/** Ob eine Angabe (etwa `quelle` im Manifest) dieses Repo nennt; GitHub und Forgejo unterscheiden Groß- und Kleinschreibung nicht. */
export function istQuelle(text: string, quelle: Pick<Quelle, 'art' | 'host' | 'besitzer' | 'repo'>): boolean {
  const gelesen = quelleLesen(text, quelle.art === 'privat' ? quelle.host : undefined);
  const name = ({ host, besitzer, repo }: Pick<Quelle, 'host' | 'besitzer' | 'repo'>): string => `${host}/${besitzer}/${repo}`.toLowerCase();
  return gelesen.ok && name(gelesen) === name(quelle);
}

/** Die Teile einer Adresse; `undefined`, wenn Besitzer oder Repo nicht taugen. */
function gelesen(art: Quelle['art'], host: string, besitzer: string | undefined, name: string | undefined): QuelleErgebnis | undefined {
  const repo = name?.replace(/\.git$/, '');
  if (besitzer === undefined || repo === undefined || ['', '.', '..'].includes(repo)) {
    return undefined;
  }
  return { ok: true, art, host, besitzer, repo, fremd: art === 'github' && besitzer.toLowerCase() !== EIGENER_BESITZER };
}

function ablehnung(privat: string | undefined): QuelleErgebnis {
  const grund =
    privat === undefined
      ? 'Die Quelle muss ein öffentliches Repo auf github.com sein: https://github.com/<besitzer>/<repo>.'
      : `Die Quelle muss ein öffentliches Repo auf github.com oder ein Repo auf ${privat} sein: https://github.com/<besitzer>/<repo> oder https://${privat}/<besitzer>/<repo>.`;
  return { ok: false, grund };
}

/** `privat` ist der Host der privaten Quelle; ohne Angabe gibt es nur GitHub. */
export function quelleLesen(text: string, privat?: string): QuelleErgebnis {
  const adresse = text.trim();
  const github = ADRESSE.exec(adresse);
  const eigener = PRIVATE_ADRESSE.exec(adresse);
  const treffer =
    github !== null
      ? gelesen('github', 'github.com', github[1], github[2])
      : eigener?.[1]?.toLowerCase() === privat && privat !== undefined
        ? gelesen('privat', privat, eigener?.[2], eigener?.[3])
        : undefined;
  return treffer ?? ablehnung(privat);
}

/**
 * Eine Adresse auf einem Server ohne Lizenzschlüssel: Ist sie auf einem anderen Host wohlgeformt, gilt er als privat, und erst
 * `paketQuelle` nennt den fehlenden Schlüssel, ohne Netzzugriff. Alles andere wird wie ohne private Quelle gelesen.
 */
export function quelleOhneSchluesselLesen(text: string): QuelleErgebnis {
  const host = /^(?:git\+)?https:\/\/([^/]+)\//.exec(text.trim())?.[1] ?? '';
  const gelesen = quelleLesen(text, serverName(`https://${host}`));
  return gelesen.ok ? gelesen : quelleLesen(text);
}

/**
 * Die Quelle zur Herkunft eines installierten Pakets (`<host>/<besitzer>/<repo>`). Ohne private Quelle auf dem Server gilt jeder
 * andere Host als privat: dann nennt erst `paketQuelle` den fehlenden Lizenzschlüssel.
 */
export function herkunftLesen(herkunft: string, privat?: string): QuelleErgebnis {
  return quelleLesen(`https://${herkunft}`, privat ?? herkunft.split('/', 1)[0]);
}

/** Woran SQL die Herkunft eines Pakets erkennt: `<host>/<besitzer>/<repo>@…` (Operator `~`). */
export const HERKUNFT_PAKET_MUSTER = '^[a-z0-9-]+([.][a-z0-9-]+)+/[^/@]+/[^/@]+@';

/** Die Herkunft, wie sie in der Registry steht. Die Version gehört nicht hinein: den Stand nennt der Commit. */
export function herkunftText({ host, besitzer, repo }: Quelle, commit: string): string {
  return `${host}/${besitzer}/${repo}@${commit}`;
}
