/**
 * Der Zugriff auf GitHub (COPI-261): nur zwei Hosts, ohne Token und ohne Angaben zur Instanz.
 */
import { abgelehnt, apiLesen, commitFolgen, dateiHolen, spaeter, tagNamen, type Gegenstelle, type PaketFehler, type PaketQuelle } from './netz.js';
import type { Quelle } from './quelle.js';

const API = 'https://api.github.com';
const ARCHIV = 'https://codeload.github.com';

function statusFehler({ status, headers }: Response): PaketFehler {
  if (status === 429 || (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')))) {
    return spaeter('GitHub begrenzt gerade die Zahl der Anfragen.');
  }
  return status >= 500 || status === 408 ? spaeter(`GitHub antwortet mit Status ${String(status)}.`) : abgelehnt(`GitHub antwortet mit Status ${String(status)}.`);
}

const GITHUB: Gegenstelle = {
  name: 'GitHub',
  von: 'von GitHub',
  hosts: [new URL(API).hostname, new URL(ARCHIV).hostname],
  // Kein Token, keine Angaben zur Instanz.
  kopf: () => ({ 'user-agent': 'cockpit-installer' }),
  fehler: statusFehler,
};

export function githubQuelle({ besitzer, repo }: Quelle, archivHoechstens: number, zuGross: string): PaketQuelle {
  const api = `${API}/repos/${besitzer}/${repo}`;
  const repoFehlt = `Das Repo ${besitzer}/${repo} wurde nicht gefunden oder nicht öffentlich.`;
  return {
    async tags(netz) {
      const refs = await apiLesen(netz, GITHUB, `${api}/git/matching-refs/tags/v`);
      if (refs === undefined) {
        throw abgelehnt(repoFehlt);
      }
      return tagNamen(GITHUB, refs);
    },
    async commit(netz, tag) {
      const ref = await apiLesen(netz, GITHUB, `${api}/git/ref/tags/${tag}`);
      if (ref === undefined) {
        throw abgelehnt((await apiLesen(netz, GITHUB, api)) === undefined ? repoFehlt : `Den Tag ${tag} gibt es im Repo ${besitzer}/${repo} nicht.`);
      }
      return commitFolgen(ref, tag, (sha) => apiLesen(netz, GITHUB, `${api}/git/tags/${sha}`));
    },
    archiv: (netz, commit) => dateiHolen(netz, GITHUB, `${ARCHIV}/${besitzer}/${repo}/tar.gz/${commit}`, archivHoechstens, zuGross),
  };
}
