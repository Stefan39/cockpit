/**
 * Die Regel des Ersteinrichtungs-Assistenten (COPI-259, E10): welche Schritte es gibt, welche davon Pflicht sind und in
 * welchem Zustand ein Schritt steht. Rein, ohne Datenbank; die Zeilen der erledigten Schritte liest `speicher.ts`.
 *
 * Pflicht sind Domain und SMTP. Sie entscheiden, ob die Einrichtung offen ist (Hinweis auf der Übersicht, Weiterleitung nach dem
 * ersten Faktor). Die übrigen Schritte lassen sich bestätigen oder überspringen und halten den Assistenten nie offen.
 */
export const SCHRITTE = ['domain', 'passkey', 'smtp', 'ki-system', 'kanaele', 'betriebs-admin'] as const;
export type Schritt = (typeof SCHRITTE)[number];

export const PFLICHT: readonly Schritt[] = ['domain', 'smtp'];

export type Aktion = 'bestaetigen' | 'ueberspringen';
export type Zustand = 'erledigt' | 'offen' | 'nicht-moeglich';

/**
 * Was ein Schritt über `POST /einrichtung/:schritt` annimmt. Die Domain nur bestätigt (und nur bei passendem Host), SMTP nie:
 * er wird allein durch eine Testmail ohne Fehler erledigt (`POST /einrichtung/smtp/test`). Der Passkey wird in „Mein Konto"
 * eingerichtet und hier höchstens übersprungen.
 */
export const AKTIONEN: Readonly<Record<Schritt, readonly Aktion[]>> = {
  domain: ['bestaetigen'],
  passkey: ['ueberspringen'],
  smtp: [],
  'ki-system': ['bestaetigen', 'ueberspringen'],
  kanaele: ['bestaetigen', 'ueberspringen'],
  'betriebs-admin': ['bestaetigen', 'ueberspringen'],
};

/** Was die Umgebung der Instanz zu den Schritten sagt (Variablen, Datenbank); je Anfrage gelesen. */
export interface EinrichtungsUmgebung {
  /** `COCKPIT_DOMAIN`; ohne sie lässt sich die Domain nicht bestätigen. */
  readonly domain: string | undefined;
  /** Mailversand eingerichtet (`SMTP_HOST` und `SMTP_FROM`). */
  readonly smtp: boolean;
  /** Koordinator-Agent angebunden (`COCKPIT_KOORDINATOR_URL` und `_SECRET`). */
  readonly ki: boolean;
  /** Das Konto hat einen Passkey. */
  readonly passkeyVorhanden: boolean;
  /** Es gibt einen aktiven Betriebs-Admin. */
  readonly aktiverAdmin: boolean;
}

export function istSchritt(wert: string): wert is Schritt {
  return (SCHRITTE as readonly string[]).includes(wert);
}

export function istAktion(wert: unknown): wert is Aktion {
  return wert === 'bestaetigen' || wert === 'ueberspringen';
}

/** Offen, solange ein Pflichtschritt fehlt. */
export function einrichtungOffen(erledigt: ReadonlySet<Schritt>): boolean {
  return PFLICHT.some((schritt) => !erledigt.has(schritt));
}

/**
 * Der Zustand eines Schritts. Ein erledigter bleibt erledigt, auch wenn die Umgebung ihn heute nicht mehr hergäbe. Domain und
 * SMTP sind nicht möglich, wenn die Umgebung sie nicht setzt; ein vorhandener Passkey und ein aktiver Betriebs-Admin gelten
 * als erledigt, ohne dass jemand es bestätigt.
 */
export function schrittZustand(schritt: Schritt, umgebung: EinrichtungsUmgebung, erledigt: ReadonlySet<Schritt>): Zustand {
  if (erledigt.has(schritt)) {
    return 'erledigt';
  }
  switch (schritt) {
    case 'domain':
      return umgebung.domain === undefined ? 'nicht-moeglich' : 'offen';
    case 'smtp':
      return umgebung.smtp ? 'offen' : 'nicht-moeglich';
    case 'passkey':
      return umgebung.passkeyVorhanden ? 'erledigt' : 'offen';
    case 'betriebs-admin':
      return umgebung.aktiverAdmin ? 'erledigt' : 'offen';
    default:
      return 'offen';
  }
}

/** Der Host einer Anfrage ohne Port und Schreibweise. */
function hostOhnePort(host: string): string {
  return host.trim().toLowerCase().replace(/:\d+$/, '');
}

/** Ob der Host der Anfrage (`Host`-Kopf, mit oder ohne Port) die konfigurierte Domain ist. */
export function domainPasst(domain: string | undefined, host: string | undefined): boolean {
  return domain !== undefined && host !== undefined && hostOhnePort(domain) === hostOhnePort(host);
}
