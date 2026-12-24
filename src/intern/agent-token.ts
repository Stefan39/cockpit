/**
 * Ein Token für den Agenten eines Moduls, erzeugt in der Verwaltung (COPI-261). Token, Protokolleintrag und Sicherheitsereignis
 * (`kern.agent-token-neu`, G3) gelten zusammen oder gar nicht; die Mails dazu gehen erst danach hinaus.
 *
 * `bisher` ist die Nummer des jüngsten Tokens auf der Seite, von der die Anfrage kommt. Passt sie nicht mehr, wurde die Seite schon
 * einmal abgeschickt (Doppelklick, Neuladen der Antwort): dann entsteht kein weiteres Token, von dem niemand weiß.
 *
 * Ob der Zugang ein Token erzeugen darf (G3), entscheidet die Freigabe, die beim Schreiben gilt: Sie ist bis zum Ende der Transaktion
 * gesperrt. Senkt der Betriebs-Admin sie danach, bleibt das Token gültig, bis es jemand widerruft.
 */
import type { Zugang } from '../auth/berechtigung.js';
import { inTransaktion } from '../datenbank/transaktion.js';
import { kernEreignisSpeichern, zustellungStarten, type MeldeUmgebung } from '../ereignisse/melden.js';
import { AGENT_SCOPES, agentTokenErlaubt, juengstesToken, tokenName } from '../module/agenten-pruefliste.js';
import { betreuerZugriffSperren } from '../module/betreuer-zugriff.js';
import { aktiveModule, modulSperren } from '../module/modul-speicher.js';
import type { TokenBindung } from './modul-bindung.js';
import { apiTokenEintragen, gebundeneZugaenge } from './token-speicher.js';

export interface AgentTokenWunsch {
  readonly bindung: TokenBindung;
  readonly zugang: Zugang;
  readonly konto: string;
  readonly bisher: string;
}

export type AgentTokenErgebnis = { readonly ok: true; readonly id: number; readonly token: string } | { readonly ok: false; readonly grund: 'veraltet' | 'unbekannt' | 'freigabe' };

export async function agentTokenErzeugen(umgebung: MeldeUmgebung, { bindung, zugang, konto, bisher }: AgentTokenWunsch): Promise<AgentTokenErgebnis> {
  let ereignis: number | undefined;
  const ergebnis = await inTransaktion(umgebung.pool, async (client): Promise<AgentTokenErgebnis> => {
    await modulSperren(client, bindung.modul);
    await betreuerZugriffSperren(client, bindung.modul);
    const modul = (await aktiveModule(client)).find(({ kennung }) => kennung === bindung.modul);
    if (modul?.manifest?.agenten.some((agent) => agent.kennung === bindung.agent) !== true) {
      return { ok: false, grund: 'unbekannt' };
    }
    if (!agentTokenErlaubt(zugang, modul)) {
      return { ok: false, grund: 'freigabe' };
    }
    if (String(juengstesToken(await gebundeneZugaenge(client, bindung.modul), bindung.agent)) !== bisher) {
      return { ok: false, grund: 'veraltet' };
    }
    const { id, token } = await apiTokenEintragen(client, { name: tokenName(bindung.agent), scopes: AGENT_SCOPES, akteur: konto, bindung });
    ereignis = await kernEreignisSpeichern(client, umgebung, { schluessel: 'kern.agent-token-neu' });
    if (ereignis === undefined) {
      throw new Error('Sicherheitsereignis nicht gespeichert, kein Token erzeugt');
    }
    return { ok: true, id, token };
  });
  if (ereignis !== undefined) {
    zustellungStarten(umgebung, ereignis);
  }
  return ergebnis ?? { ok: false, grund: 'unbekannt' };
}
