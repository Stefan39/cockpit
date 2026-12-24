/**
 * Ein Token für den Agenten eines Moduls, erzeugt in der Verwaltung (COPI-261). Token, Protokolleintrag und Sicherheitsereignis
 * (`kern.agent-token-neu`, G3) gelten zusammen oder gar nicht; die Mails dazu gehen erst danach hinaus.
 *
 * `bisher` ist die Nummer des jüngsten Tokens auf der Seite, von der die Anfrage kommt. Passt sie nicht mehr, wurde die Seite schon
 * einmal abgeschickt (Doppelklick, Neuladen der Antwort): dann entsteht kein weiteres Token, von dem niemand weiß.
 */
import { inTransaktion } from '../datenbank/transaktion.js';
import { kernEreignisSpeichern, zustellungStarten, type MeldeUmgebung } from '../ereignisse/melden.js';
import { AGENT_SCOPES, juengstesToken, tokenName } from '../module/agenten-pruefliste.js';
import { aktiveModule, modulSperren } from '../module/modul-speicher.js';
import type { TokenBindung } from './modul-bindung.js';
import { apiTokenEintragen, gebundeneZugaenge } from './token-speicher.js';

export interface AgentTokenWunsch {
  readonly bindung: TokenBindung;
  readonly konto: string;
  readonly bisher: string;
}

export type AgentTokenErgebnis = { readonly ok: true; readonly name: string; readonly token: string } | { readonly ok: false; readonly grund: 'veraltet' | 'unbekannt' };

export async function agentTokenErzeugen(umgebung: MeldeUmgebung, { bindung, konto, bisher }: AgentTokenWunsch): Promise<AgentTokenErgebnis> {
  const name = tokenName(bindung.agent);
  let ereignis: number | undefined;
  const ergebnis = await inTransaktion(umgebung.pool, async (client): Promise<AgentTokenErgebnis> => {
    await modulSperren(client, bindung.modul);
    const manifest = (await aktiveModule(client)).find((modul) => modul.kennung === bindung.modul)?.manifest;
    if (manifest?.agenten.some((agent) => agent.kennung === bindung.agent) !== true) {
      return { ok: false, grund: 'unbekannt' };
    }
    if (String(juengstesToken(await gebundeneZugaenge(client, bindung.modul), bindung.agent)) !== bisher) {
      return { ok: false, grund: 'veraltet' };
    }
    const { token } = await apiTokenEintragen(client, { name, scopes: AGENT_SCOPES, akteur: konto, bindung });
    ereignis = await kernEreignisSpeichern(client, umgebung, { schluessel: 'kern.agent-token-neu' });
    if (ereignis === undefined) {
      throw new Error('Sicherheitsereignis nicht gespeichert, kein Token erzeugt');
    }
    return { ok: true, name, token };
  });
  if (ereignis !== undefined) {
    zustellungStarten(umgebung, ereignis);
  }
  return ergebnis ?? { ok: false, grund: 'unbekannt' };
}
