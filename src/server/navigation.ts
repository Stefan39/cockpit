/**
 * Die Navigation der angemeldeten Seiten (COPI-259): eine reine Funktion, damit die Regel an einer Stelle steht und ohne
 * Server testbar ist.
 *
 *   * Reihenfolge: „Dashboard", dann die Gruppen aus `zugang.navigation` (Registry, Erweiterungen und Einstellungen der
 *     Instanz, schon nach Sichtbarkeit und Recht gefiltert, siehe `navigation-lesen.ts`), unten „Verwaltung" (nur mit
 *     mindestens einem Verwaltungsrecht) und „Mein Konto". Keine Einträge „Nachrichten", „Meldungen", „Mehr", „Einladen":
 *     Chat und Meldungen sind Seiten, aber nur noch aus der Glocke erreichbar.
 *   * Die Zahl an einem Eintrag: bei Modulen mit `badge` die ungelesenen Zeilen ihres Postfachs, bei „Freigaben" die
 *     offenen Entwürfe der Repo-Wache.
 *   * Markiert ist der Eintrag mit dem längsten Pfad-Präfix der Anfrage (`aktuell`), nie mehr als einer.
 *
 * **Ein Link ist keine Zugriffsregel.** Wer ein Ziel nicht sieht, kommt trotzdem nicht hin, weil die Route selbst
 * prüft (Tor, Rechte). Die Navigation zeigt nur, was diese Prüfung ohnehin durchlässt, und nutzt dafür dieselbe Regel
 * (`hatRecht`, in der Registry `modulZugriffErlaubt`), nicht eine zweite.
 */
import { hatRecht, type Recht, type Zugang } from '../auth/berechtigung.js';
import { letzterTag } from '../auth/betreuer-gueltig.js';
import { datumText } from '../chat/ansicht.js';
import { KERN_KENNUNG } from '../module/manifest/kern.js';
import type { MenueEintrag } from '../module/manifest/registry.js';
import type { PosteingangAnsicht } from '../posteingang/posteingang.js';

export type NavSeite = 'dashboard' | 'modul' | 'betrieb' | 'verwaltung' | 'konto' | 'benachrichtigungen' | 'chat' | 'meldungen';

/** Die Symbole, die `views/partials/symbol.eta` kennt und die Code außerhalb der Views nennt. */
export type Symbol = 'haus' | 'chat' | 'module' | 'glocke' | 'mehr' | 'personen' | 'agenten' | 'uhr' | 'zahnrad' | 'person' | 'posteingang' | 'mail' | 'koffer' | 'haken' | 'menue';

export interface NavEintragAnsicht {
  readonly text: string;
  readonly href: string;
  readonly aktuell: boolean;
  /** Die Zahl am Eintrag; `undefined` bei null. */
  readonly zahl: number | undefined;
  /** Was die Zahl zählt, als Klartext für Screenreader („offen" bei Freigaben, sonst „ungelesen"); nur mit `zahl`. */
  readonly zahlWort?: 'offen' | 'ungelesen';
  /** Der Hinweispunkt „Update installierbar" (COPI-140); nur „Verwaltung" kann ihn tragen. */
  readonly punkt?: boolean;
}

export interface NavGruppeAnsicht {
  readonly kennung: string;
  readonly name: string;
  /** Der Standard der Instanz; den Stand je Nutzer hält der Browser. */
  readonly offen: boolean;
  readonly eintraege: readonly NavEintragAnsicht[];
}

export interface Navigation {
  readonly dashboard: NavEintragAnsicht;
  readonly gruppen: readonly NavGruppeAnsicht[];
  /** `undefined` ohne Verwaltungsrecht. */
  readonly verwaltung: NavEintragAnsicht | undefined;
  readonly konto: NavEintragAnsicht;
  /** Der Pfad der Seite: dorthin kehrt der Dark-Mode-Schalter zurück. */
  readonly pfad: string;
  /** Der Hinweis „Vertretung bis 10.01.2027“ für einen Betreuer, der gerade den Betriebs-Admin vertritt (COPI-259, E5); sonst nichts. */
  readonly vertretungHinweis?: string | undefined;
  /** Der Name der Rolle, die die Person gerade ansieht (Ansicht als Rolle, COPI-259, E6); sonst nichts. Das Band darüber trägt „Beenden“. */
  readonly vorschau?: string | undefined;
  /** Ein Abmelden gibt es nur mit Sitzung: sonst gäbe es nichts, wovon man sich abmeldet. */
  readonly abmelden: boolean;
  /** Der Hinweis „Update verfügbar" mit dem Text der Wache; `undefined` ohne (auch für jede Kundenrolle). */
  readonly updateHinweis: { readonly text: string } | undefined;
  /** Die Glocke in der Kopfzeile; `undefined` ohne Sitzung samt zweitem Faktor. */
  readonly glocke: PosteingangAnsicht | undefined;
}

/** Wo eine Seite steht, wenn die Aufrufstelle keinen Pfad nennt. */
const SEITEN_PFAD: Readonly<Record<NavSeite, string>> = {
  dashboard: '/',
  modul: '/module',
  betrieb: '/agenten',
  verwaltung: '/verwaltung',
  konto: '/konto',
  benachrichtigungen: '/benachrichtigungen',
  chat: '/chat',
  meldungen: '/meldungen',
};

const HREF_DASHBOARD = '/';
const DASHBOARD_SEITEN = '/dashboard';
const HREF_VERWALTUNG = '/verwaltung';
const HREF_KONTO = '/konto';
const HREF_FREIGABEN = '/freigaben';

/** Seiten, die zu „Verwaltung" und „Mein Konto" gehören, ohne unter deren Pfad zu liegen (die bisherigen Adressen). */
const GEHOERT_ZU: Readonly<Record<string, readonly string[]>> = {
  [HREF_VERWALTUNG]: ['/benutzer', '/einladung'],
  [HREF_KONTO]: ['/einstellungen', '/sicherheit'],
};

/** Die Rechte, mit denen die Verwaltung etwas anbietet. */
const VERWALTUNGSRECHTE: readonly Recht[] = ['erscheinungsbild_aendern', 'update_beantragen', 'benutzer_sehen', 'betreuer_zugriff_freigeben', 'betriebs_admins_betreuen', 'rollen_verwalten', 'module_installieren', 'technik_sehen'];

/** Ob die Verwaltung dem Konto etwas anbietet (mindestens ein Verwaltungsrecht); sonst gibt es weder Eintrag noch Seite. */
export function verwaltungSichtbar(zugang: Zugang | undefined): zugang is Zugang {
  return zugang !== undefined && VERWALTUNGSRECHTE.some((recht) => hatRecht(zugang, recht));
}

function unterPfad(pfad: string, wurzel: string): boolean {
  return pfad === wurzel || pfad.startsWith(`${wurzel}/`);
}

/** Wie gut ein Eintrag zum Pfad passt: die Länge des längsten passenden Präfixes, 0 ohne Treffer. */
function trefferLaenge(href: string, pfad: string): number {
  if (href === HREF_DASHBOARD) {
    return pfad === HREF_DASHBOARD || unterPfad(pfad, DASHBOARD_SEITEN) ? 1 : 0;
  }
  return Math.max(0, ...[href, ...(GEHOERT_ZU[href] ?? [])].filter((wurzel) => unterPfad(pfad, wurzel)).map((wurzel) => wurzel.length));
}

function pfadOhneAbfrage(pfad: string): string {
  const ende = pfad.search(/[?#]/);
  return ende === -1 ? pfad : pfad.slice(0, ende);
}

/** Die Zahl am Eintrag und was sie zählt: bei „Freigaben" die offenen Entwürfe, bei Modulen mit `badge` das Ungelesene. */
function zahlAn(eintrag: MenueEintrag, zugang: Zugang): Pick<NavEintragAnsicht, 'zahl' | 'zahlWort'> {
  const freigaben = eintrag.modul === KERN_KENNUNG && eintrag.pfad === HREF_FREIGABEN;
  const zahl = freigaben ? zugang.freigaben?.offen : eintrag.badge ? zugang.posteingang?.postfaecher[eintrag.modul] : undefined;
  return zahl !== undefined && zahl > 0 ? { zahl, zahlWort: freigaben ? 'offen' : 'ungelesen' } : { zahl: undefined };
}

type Roh = Omit<NavEintragAnsicht, 'aktuell'>;

/** Die Einträge einer Gruppe samt Zahl, noch ohne Markierung. */
function rohEintraege(zugang: Zugang | undefined): Roh[][] {
  return (zugang?.navigation?.gruppen ?? []).map((gruppe) =>
    gruppe.eintraege.map((eintrag) => ({ text: eintrag.text, href: eintrag.pfad, ...(zugang ? zahlAn(eintrag, zugang) : { zahl: undefined }) })),
  );
}

/**
 * Die Navigation einer Seite. `pfad` ist der Pfad der Anfrage (`request.url`): nach ihm richtet sich die Markierung;
 * ohne Angabe gilt der übliche Pfad der Seite.
 */
export function navigationFuerZugang(aktuell: NavSeite, zugang: Zugang | undefined, pfad?: string): Navigation {
  const seitenPfad = pfadOhneAbfrage(pfad ?? SEITEN_PFAD[aktuell]);
  const dashboard: Roh = { text: 'Dashboard', href: HREF_DASHBOARD, zahl: undefined };
  const verwaltung: Roh | undefined = verwaltungSichtbar(zugang)
    ? { text: 'Verwaltung', href: HREF_VERWALTUNG, zahl: undefined, punkt: zugang.updateInstallierbar === true && (hatRecht(zugang, 'technik_sehen') || hatRecht(zugang, 'module_installieren')) }
    : undefined;
  const konto: Roh = { text: 'Mein Konto', href: HREF_KONTO, zahl: undefined };
  const gruppenRoh = rohEintraege(zugang);
  const alle = [dashboard, ...gruppenRoh.flat(), ...(verwaltung ? [verwaltung] : []), konto];
  const besterTreffer = Math.max(0, ...alle.map((eintrag) => trefferLaenge(eintrag.href, seitenPfad)));
  // Der erste Eintrag mit dem längsten Treffer ist markiert, nie zwei (dieselbe Adresse kann in zwei Gruppen stehen).
  const markiert = besterTreffer === 0 ? undefined : alle.find((eintrag) => trefferLaenge(eintrag.href, seitenPfad) === besterTreffer);
  const ansicht = (eintrag: Roh): NavEintragAnsicht => ({ ...eintrag, aktuell: eintrag === markiert });
  return {
    dashboard: ansicht(dashboard),
    gruppen: (zugang?.navigation?.gruppen ?? []).map((gruppe, stelle) => ({
      kennung: gruppe.kennung,
      name: gruppe.name,
      offen: gruppe.offen,
      eintraege: (gruppenRoh[stelle] ?? []).map(ansicht),
    })),
    verwaltung: verwaltung && ansicht(verwaltung),
    konto: ansicht(konto),
    pfad: seitenPfad,
    abmelden: zugang?.angemeldet === true,
    // Zusätzlich zum Laden (nur mit `technik_sehen`) hier noch einmal am Recht festgemacht: ein Hinweis erreicht nie eine Kundenrolle.
    updateHinweis: zugang?.updateVerfuegbar !== undefined && hatRecht(zugang, 'technik_sehen') ? zugang.updateVerfuegbar : undefined,
    glocke: zugang?.posteingang,
    vorschau: zugang?.vorschau?.name,
    vertretungHinweis: zugang?.vertretungBis ? `Vertretung bis ${datumText(letzterTag(zugang.vertretungBis))}` : undefined,
  };
}
