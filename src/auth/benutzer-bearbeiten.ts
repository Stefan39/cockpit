/**
 * Wer an wem was bearbeiten darf (COPI-46) — reine Funktionen, die eine Stelle, an der die Regel steht. Seite,
 * Bestätigung und Ausführung fragen alle hier.
 *
 * **Die Grundregel: man bearbeitet nur Konten mit niedrigerer Rolle als der eigenen.** Der Betreuer also Betriebs-Admins
 * und Mitarbeiter, der Betriebs-Admin nur Mitarbeiter. Eine Ausnahme (COPI-279, K1): Ein Betriebs-Admin darf einen
 * **anderen** Betriebs-Admin entfernen, und nur das; ausgeführt wird es von `adminEntfernen`. Die Vertretung zählt dafür
 * nicht (die Betreuung nimmt die Seite Betriebs-Admins). Aus der Grundregel folgt ohne eigene Sonderfälle:
 *
 *   * **Den Betreuer bearbeitet niemand** in der Oberfläche — es gibt keine höhere Rolle. Seine Übergabe bleibt beim
 *     Server-Kommando (ADR 13.1).
 *   * **Das eigene Konto** hat dieselbe Rolle, nicht eine niedrigere: niemand sperrt sich selbst aus oder stuft sich
 *     herab. (Es wird zusätzlich über die Kennung ausgeschlossen — falls je zwei Konten derselben Rolle einander
 *     bearbeiten dürften, bliebe das eigene trotzdem zu.)
 *   * Eine **unbekannte Rolle** — beim Handelnden wie beim Ziel — hat keinen Rang: nichts ist erlaubt.
 *
 * Die Aktionen (Stefans Entscheidung vom 22.09.2026):
 *
 *   * `name` — den Anzeigenamen ändern (angemeldet wird mit der E-Mail, nicht mit dem Namen);
 *   * `email` — eine neue E-Mail-Adresse beantragen; sie gilt erst, wenn ihr Postfach den Link bestätigt (COPI-47);
 *   * `rolle` — zwischen Betriebs-Admin und Mitarbeiter wechseln; nur mit `rollen_aendern` (Betreuer), und nur in eine
 *     Rolle, die ebenfalls niedriger ist als die eigene. `betreuer` ist nie ein Ziel;
 *   * `entfernen` — das Konto löschen; das Protokoll bleibt;
 *   * `zuruecksetzen` — der zweite Faktor, wie das Entsperren aus COPI-28: Faktoren, Passwort und Sitzungen entwertet,
 *     ein Link zur persönlichen Übergabe.
 *
 * **Frische Anmeldung:** jede dieser Aktionen verlangt eine Sitzung, die höchstens 15 Minuten alt ist, oder eine Bestätigung
 * mit einem zweiten Faktor (COPI-277, direkt in der Aktion). Wer eine fremde Sitzung übernommen hat, hat sie meist nicht gerade
 * erst mit Passwort und zweitem Faktor geöffnet und hat auch den Faktor nicht.
 */
import { hatRecht, istRolle, istVergebbareRolle, kontoRolle, ROLLE_ADMIN, ROLLE_BETREUER, ROLLEN_RANG, type VergebbareRolle, type Zugang } from './berechtigung.js';

export const BEARBEITEN_AKTIONEN = ['name', 'email', 'rolle', 'entfernen', 'zuruecksetzen'] as const;

export type BearbeitenAktion = (typeof BEARBEITEN_AKTIONEN)[number];

export function istBearbeitenAktion(wert: unknown): wert is BearbeitenAktion {
  return typeof wert === 'string' && (BEARBEITEN_AKTIONEN as readonly string[]).includes(wert);
}


function rang(rolle: unknown): number | undefined {
  return istRolle(rolle) ? ROLLEN_RANG[rolle] : undefined;
}

/** Das Konto, das bearbeitet werden soll: Kennung und Rolle, wie sie gerade in der Datenbank stehen. */
export interface BearbeitenZiel {
  readonly id: string;
  readonly rolle: string;
}

/** Steht der Handelnde über dem Ziel, und ist es nicht er selbst? */
function darueber(akteur: Zugang, ziel: BearbeitenZiel): boolean {
  const eigener = rang(kontoRolle(akteur));
  const fremder = rang(ziel.rolle);
  return (
    akteur.benutzerId !== undefined &&
    ziel.id !== akteur.benutzerId &&
    eigener !== undefined &&
    fremder !== undefined &&
    fremder < eigener
  );
}

/** Darf dieser Zugang das Konto **ändern** (Grundregel)? Entfernen allein (K1) zählt nicht, auch nicht für eigene Rollen. */
export function darfKontoAendern(akteur: Zugang, ziel: BearbeitenZiel): boolean {
  return hatRecht(akteur, 'benutzer_bearbeiten') && darueber(akteur, ziel);
}

/** K1: ein Betriebs-Admin an einem anderen. Es zählt die eigene Rolle, nicht `kontoRolle` (die Vertretung nicht). */
function adminAnAdmin(akteur: Zugang, ziel: BearbeitenZiel): boolean {
  return akteur.rolle === ROLLE_ADMIN && ziel.rolle === ROLLE_ADMIN && akteur.benutzerId !== undefined && ziel.id !== akteur.benutzerId;
}

/** Was dieser Zugang an diesem Konto tun darf, in fester Reihenfolge; leer, wenn nichts. Ohne Blick auf die Uhr. */
export function erlaubteAktionen(akteur: Zugang, ziel: BearbeitenZiel): readonly BearbeitenAktion[] {
  if (darfKontoAendern(akteur, ziel)) {
    return BEARBEITEN_AKTIONEN.filter((aktion) => aktion !== 'rolle' || hatRecht(akteur, 'rollen_aendern'));
  }
  return hatRecht(akteur, 'benutzer_bearbeiten') && adminAnAdmin(akteur, ziel) ? ['entfernen'] : [];
}

/** Gilt K2 für diesen Zugang nicht? Nur für den Hauptbetreuer auf der Betreiber-Instanz. */
export function adminAusnahme(akteur: Zugang): boolean {
  return akteur.rolle === ROLLE_BETREUER && akteur.betreiberInstanz === true;
}

/** Die Rollen, die dieser Zugang diesem Konto geben darf: niedriger als die eigene, vergebbar, nicht die bisherige. */
export function vergebbareRollenFuer(akteur: Zugang, ziel: BearbeitenZiel): readonly VergebbareRolle[] {
  const eigener = rang(kontoRolle(akteur));
  if (!erlaubteAktionen(akteur, ziel).includes('rolle') || eigener === undefined) {
    return [];
  }
  return (['betriebs_admin', 'betrieb_mitarbeiter'] as const).filter(
    (rolle) => istVergebbareRolle(rolle) && ROLLEN_RANG[rolle] < eigener && rolle !== ziel.rolle,
  );
}

/** So lange gilt eine Anmeldung als frisch. */
export const FRISCH_MS = 15 * 60_000;

/**
 * Ist die Sitzung höchstens 15 Minuten alt, oder gilt noch eine Bestätigung mit einem zweiten Faktor (COPI-277)? Ohne beides
 * nie; eine Sitzung aus der Zukunft zählt nicht, eine Bestätigung ist zu ihrem Ablaufzeitpunkt vorbei.
 */
export function frischAngemeldet(akteur: Zugang, jetzt: Date): boolean {
  if (akteur.bestaetigtBis !== undefined && akteur.bestaetigtBis.getTime() > jetzt.getTime()) {
    return true;
  }
  const seit = akteur.angemeldetSeit;
  if (seit === undefined) {
    return false;
  }
  const alter = jetzt.getTime() - seit.getTime();
  return alter >= 0 && alter <= FRISCH_MS;
}
