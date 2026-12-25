/**
 * Die private Quelle (COPI-261): ein Forgejo-Server, Version 16, mit Lizenzschlüssel `<kunde>:<zugang>`. Nur `<zugang>` geht an den
 * Server, nur im Kopf und nur an genau seinen Host über https. Der Schlüssel steht in keiner Adresse und keiner Meldung.
 *
 * Gemessen an Forgejo 16.0.7: Ein fehlendes Recht sieht wie ein fehlendes Repo aus (404), ein falscher Zugang ist 401 mit dem Wert
 * in der Antwort, und `git/refs/tags/<name>` liefert alle Refs, die so beginnen.
 */
import { abgelehnt, apiLesen, commitFolgen, dateiHolen, spaeter, tagNamen, type Gegenstelle, type PaketFehler, type PaketQuelle } from './netz.js';
import { privaterHostAus, type Quelle } from './quelle.js';

/** Server und Lizenzschlüssel der privaten Quelle (`COCKPIT_PRIVATE_QUELLE`, `COCKPIT_LIZENZSCHLUESSEL`). */
export interface PrivaterZugang {
  readonly host: string;
  readonly schluessel: string;
}

/** `<kunde>:<zugang>`; nur Zeichen, die ohne Weiteres in Repo-Namen und Köpfe passen. */
const SCHLUESSEL = /^(?!\.{1,2}:)[A-Za-z0-9._-]{1,100}:[A-Za-z0-9._~+/=-]{1,200}$/;

/** Beide Werte oder keiner; wirft bei halber oder falscher Angabe, ohne den Wert zu nennen. */
export function privaterZugangAus(quelle: string | undefined, schluessel: string | undefined): PrivaterZugang | undefined {
  const wert = schluessel?.trim() ?? '';
  const host = privaterHostAus(quelle);
  if (host === undefined && wert === '') {
    return undefined;
  }
  if (host === undefined || wert === '') {
    throw new Error('COCKPIT_PRIVATE_QUELLE und COCKPIT_LIZENZSCHLUESSEL gehören zusammen: setzen Sie beide oder keinen.');
  }
  if (!SCHLUESSEL.test(wert)) {
    throw new Error('COCKPIT_LIZENZSCHLUESSEL ist ungültig: erwartet <kunde>:<zugang> ohne Leerzeichen und Umlaute.');
  }
  return { host, schluessel: wert };
}

const UNERREICHBAR = 'Das Modul ist mit diesem Lizenzschlüssel nicht erreichbar. Prüfen Sie Schlüssel, Quelle und Version.';

function statusFehler({ status }: Response): PaketFehler {
  if (status === 401 || status === 403 || status === 404) {
    return abgelehnt(UNERREICHBAR);
  }
  if (status === 429) {
    return spaeter('Die private Quelle begrenzt gerade die Zahl der Anfragen.');
  }
  const meldung = `Die private Quelle antwortet mit Status ${String(status)}.`;
  return status >= 500 || status === 408 ? spaeter(meldung) : abgelehnt(meldung);
}

export function privateGegenstelle({ host, schluessel }: PrivaterZugang): Gegenstelle {
  const zugang = schluessel.slice(schluessel.indexOf(':') + 1);
  return {
    name: 'Die private Quelle',
    von: 'der privaten Quelle',
    hosts: [host],
    kopf: (adresse) => ({
      'user-agent': 'cockpit-installer',
      ...(adresse.protocol === 'https:' && adresse.host === host ? { authorization: `token ${zugang}` } : {}),
    }),
    fehler: statusFehler,
  };
}

export function forgejoQuelle({ besitzer, repo }: Quelle, zugang: PrivaterZugang, archivHoechstens: number, zuGross: string): PaketQuelle {
  const gegenstelle = privateGegenstelle(zugang);
  const api = `https://${zugang.host}/api/v1/repos/${besitzer}/${repo}`;
  const lesen = async (netz: Parameters<PaketQuelle['tags']>[0], pfad: string): Promise<unknown> => apiLesen(netz, gegenstelle, `${api}/${pfad}`);
  return {
    async tags(netz) {
      const refs = await lesen(netz, 'git/refs/tags/v');
      if (refs === undefined) {
        throw abgelehnt(UNERREICHBAR);
      }
      return tagNamen(gegenstelle, refs);
    },
    async commit(netz, tag) {
      const antwort = await lesen(netz, `git/refs/tags/${tag}`);
      const ref = [antwort].flat().find((eintrag) => (eintrag as { ref?: unknown } | null | undefined)?.ref === `refs/tags/${tag}`) as unknown;
      if (ref === undefined) {
        throw abgelehnt(UNERREICHBAR);
      }
      return commitFolgen(ref, tag, (sha) => lesen(netz, `git/tags/${sha}`));
    },
    archiv: (netz, commit) => dateiHolen(netz, gegenstelle, `${api}/archive/${commit}.tar.gz`, archivHoechstens, zuGross),
  };
}
