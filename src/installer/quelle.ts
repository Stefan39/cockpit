/**
 * Die Quelle eines Moduls (COPI-261): in 4a nur ein öffentliches Repo auf github.com, als `git+https://….git` (Feld
 * `quelle` im Manifest) oder als die Adresse aus dem Browser. Alles andere wird abgelehnt, auch Port, Zugangsdaten,
 * Abfrage, Fragment und Unterpfad. Deshalb ein enger Ausdruck statt `new URL`, das vieles still zurechtbiegt.
 */
const ADRESSE = /^(?:git\+)?https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,104})$/;

/** Wessen Module als eigen gelten (G4): eine Herkunftsangabe, keine Signatur. */
const EIGENER_BESITZER = 'stefan39';

export interface Quelle {
  readonly besitzer: string;
  readonly repo: string;
  readonly fremd: boolean;
}

export type QuelleErgebnis = ({ readonly ok: true } & Quelle) | { readonly ok: false; readonly grund: string };

/** Ob eine Angabe (etwa `quelle` im Manifest) dieses Repo nennt; GitHub unterscheidet Groß- und Kleinschreibung nicht. */
export function istQuelle(text: string, quelle: Pick<Quelle, 'besitzer' | 'repo'>): boolean {
  const gelesen = quelleLesen(text);
  return gelesen.ok && `${gelesen.besitzer}/${gelesen.repo}`.toLowerCase() === `${quelle.besitzer}/${quelle.repo}`.toLowerCase();
}

export function quelleLesen(text: string): QuelleErgebnis {
  const treffer = ADRESSE.exec(text.trim());
  const besitzer = treffer?.[1];
  const repo = treffer?.[2]?.replace(/\.git$/, '');
  if (besitzer === undefined || repo === undefined || ['', '.', '..'].includes(repo)) {
    return { ok: false, grund: 'Die Quelle muss ein öffentliches Repo auf github.com sein: https://github.com/<besitzer>/<repo>.' };
  }
  return { ok: true, besitzer, repo, fremd: besitzer.toLowerCase() !== EIGENER_BESITZER };
}
