/**
 * Die Prüfliste der Agenten eines Moduls (COPI-261): was das Manifest nennt, welche Vorlagen da sind und ob sich der Agent schon mit
 * seinem Token gemeldet hat. Rein, ohne Datenbank.
 *
 * „Verbunden" heißt nur: ein Token dieses Agenten wurde in den letzten 24 Stunden benutzt (H6). Ob der Agent tut, was er soll, weiß das
 * Cockpit nicht.
 */
import { ROLLE_ADMIN, type Zugang } from '../auth/berechtigung.js';
import { agentRolleZu } from '../installer/rollen.js';
import type { ApiTokenZeile } from '../intern/token-speicher.js';
import type { ApiScope } from '../intern/token.js';
import { vorText } from '../status/zustand.js';
import type { ModulManifest } from './manifest/schema.js';
import { genannteVorlagen, paketPfad } from './modul-vorlagen.js';
import { angemeldetMitFaktor, modulHandelnErlaubt, type SichtbaresModul } from './sichtbarkeit.js';

/** Was ein Token aus der Verwaltung darf: lesen, was sein Modul betrifft, und dessen Meldungen schreiben. */
export const AGENT_SCOPES: readonly ApiScope[] = ['vorgang_lesen', 'modul_schreiben'];

const STILL_AB_MS = 24 * 60 * 60 * 1000;
const TOKEN_NAME_HOECHSTENS = 40;

/** Der Name eines Tokens aus der Kennung des Agenten, in der Form von `API_TOKEN_NAME`. */
export function tokenName(agent: string): string {
  return agent.replace(/[^a-z0-9_-]/g, '-').slice(0, TOKEN_NAME_HOECHSTENS);
}

/**
 * Wer ein Token für dieses Modul erzeugen darf (G3), zusätzlich zum Recht `module_installieren`: der Betriebs-Admin immer, die Betreuung
 * bei einem technischen Modul immer und bei einem Fachmodul nur mit der Freigabe „entscheiden" (COPI-134).
 */
export function agentTokenErlaubt(zugang: Zugang, modul: SichtbaresModul): boolean {
  return (angemeldetMitFaktor(zugang) && zugang.rolle === ROLLE_ADMIN) || modulHandelnErlaubt(zugang, modul);
}

export interface VorlageAnsicht {
  /** Zählt über alle Agenten des Moduls, ab 1. */
  readonly nummer: number;
  readonly pfad: string;
  readonly da: boolean;
  /** Ein Workflow für n8n: braucht vor dem Download den Hinweis zu falschen Zugängen. */
  readonly n8n: boolean;
}

export interface TokenAnsicht {
  readonly id: number;
  readonly agent: string;
  readonly name: string;
  readonly erzeugt: string;
  readonly benutzt: string;
}

export interface AgentAnsicht {
  readonly kennung: string;
  readonly name: string;
  readonly zweck: string;
  readonly verbindung: { readonly text: string; readonly ok: boolean };
  readonly datenbankrolle: string | undefined;
  readonly vorlagen: readonly VorlageAnsicht[];
  readonly token: readonly TokenAnsicht[];
  /** Die Nummer des jüngsten Tokens dieses Agenten, auch eines widerrufenen; 0 ohne eines. */
  readonly bisher: number;
}

export interface Pruefliste {
  readonly agenten: readonly AgentAnsicht[];
  /** Gültige Token von Agenten, die das Modul nicht (mehr) nennt: sie gelten weiter und bleiben widerrufbar. */
  readonly ohneAgent: readonly TokenAnsicht[];
}

export interface PrueflisteLage {
  /** Alle an das Modul gebundenen Zugänge, auch widerrufene. */
  readonly zugaenge: readonly ApiTokenZeile[];
  /** Die Pfade der abgelegten Vorlagen. */
  readonly vorhanden: ReadonlySet<string>;
  /** Das Schema eines installierten Pakets; nur dort gibt es die Rolle des Agenten. */
  readonly schema?: string | undefined;
  readonly jetzt: Date;
}

/** Die Nummer des jüngsten Tokens; daran erkennt das Erzeugen eine schon abgeschickte Seite. */
export function juengstesToken(zugaenge: readonly ApiTokenZeile[], agent: string): number {
  return Math.max(0, ...zugaenge.filter((zugang) => zugang.bindung?.agent === agent).map((zugang) => zugang.id));
}

function verbindung(token: readonly ApiTokenZeile[], jetzt: Date): AgentAnsicht['verbindung'] {
  if (token.length === 0) {
    return { text: 'Kein Token', ok: false };
  }
  const benutzt = token.flatMap(({ zuletztBenutztAm }) => (zuletztBenutztAm === undefined ? [] : [zuletztBenutztAm.getTime()]));
  if (benutzt.length === 0) {
    return { text: 'Noch nicht gemeldet', ok: false };
  }
  const alter = jetzt.getTime() - Math.max(...benutzt);
  const zuletzt = `zuletzt ${vorText(alter / 1000)}`;
  return alter > STILL_AB_MS ? { text: `Meldet sich nicht, ${zuletzt}`, ok: false } : { text: `Verbunden, ${zuletzt}`, ok: true };
}

function tokenAnsicht(zugang: ApiTokenZeile, jetzt: Date): TokenAnsicht {
  const vor = (wann: Date): string => vorText((jetzt.getTime() - wann.getTime()) / 1000);
  return {
    id: zugang.id,
    agent: zugang.bindung?.agent ?? '',
    name: zugang.name,
    erzeugt: vor(zugang.erzeugtAm),
    benutzt: zugang.zuletztBenutztAm === undefined ? 'nie' : vor(zugang.zuletztBenutztAm),
  };
}

export function agentenPruefliste(manifest: Pick<ModulManifest, 'agenten'>, { zugaenge, vorhanden, schema, jetzt }: PrueflisteLage): Pruefliste {
  const pfade = genannteVorlagen(manifest.agenten);
  const gueltig = zugaenge.filter((zugang) => zugang.widerrufenAm === undefined);
  const agenten = manifest.agenten.map((agent) => {
    const eigene = gueltig.filter((zugang) => zugang.bindung?.agent === agent.kennung);
    const genannt = new Set((agent.vorlagen ?? []).map(paketPfad));
    return {
      kennung: agent.kennung,
      name: agent.name,
      zweck: agent.zweck,
      verbindung: verbindung(eigene, jetzt),
      datenbankrolle: agent.datenbank === true && schema !== undefined ? agentRolleZu(schema) : undefined,
      vorlagen: pfade.flatMap((pfad, stelle) => (genannt.has(pfad) ? [{ nummer: stelle + 1, pfad, da: vorhanden.has(pfad), n8n: pfad.toLowerCase().endsWith('.n8n.json') }] : [])),
      token: eigene.map((zugang) => tokenAnsicht(zugang, jetzt)),
      bisher: juengstesToken(zugaenge, agent.kennung),
    };
  });
  const bekannt = new Set(manifest.agenten.map((agent) => agent.kennung));
  return { agenten, ohneAgent: gueltig.filter((zugang) => !bekannt.has(zugang.bindung?.agent ?? '')).map((zugang) => tokenAnsicht(zugang, jetzt)) };
}
