/**
 * Die Bindung eines Tokens an ein Modul (COPI-261, G2): Ein in der Verwaltung erzeugtes Token gilt nur für das Modul seines Agenten.
 *
 * Jede Route unter `/intern` sagt mit `modulBezug`, welches Modul eine Anfrage meint. Der Router (`zugang.ts`) lehnt ein gebundenes
 * Token ab, wenn es ein anderes ist, wenn die Anfrage keines eindeutig nennt oder wenn die Route keinen Bezug hat. Ein Token ohne
 * Bindung (Server-Kommando) ist davon nicht betroffen.
 */
import type { FastifyRequest } from 'fastify';
import { istModulKennung } from '../module/block.js';

export interface TokenBindung {
  readonly modul: string;
  readonly agent: string;
}

/** `keiner`: die Route kennt kein Modul, ein gebundenes Token hat dort nichts zu suchen. `egal`: jedes Token darf (nur `/ping`). */
export type ModulBezug = 'keiner' | 'egal' | ((request: FastifyRequest) => string | undefined);

function modulKennung(wert: unknown): string | undefined {
  return typeof wert === 'string' && istModulKennung(wert) ? wert : undefined;
}

/**
 * Das Modul aus der Abfrage. Genau einer der Namen darf vorkommen, mit genau einem Wert: Steht er zweimal da, ist er eine Liste
 * und zählt nicht. So prüft der Router denselben Wert, mit dem der Handler arbeitet.
 */
export function modulAusAbfrage(...namen: readonly string[]): (request: FastifyRequest) => string | undefined {
  return ({ query }) => {
    const abfrage = query as Readonly<Record<string, unknown>>;
    const genannt = namen.filter((name) => abfrage[name] !== undefined);
    return genannt.length === 1 ? modulKennung(abfrage[genannt[0] ?? '']) : undefined;
  };
}

/** Das Modul aus `schluessel` im Rumpf eines Ereignisses: der Teil vor dem Punkt. */
export function modulAusSchluessel({ body }: FastifyRequest): string | undefined {
  const schluessel = (body as { readonly schluessel?: unknown } | null | undefined)?.schluessel;
  return typeof schluessel === 'string' && schluessel.includes('.') ? modulKennung(schluessel.split('.', 1)[0]) : undefined;
}

/** Ob die Bindung diese Anfrage erlaubt. Im Zweifel nicht, auch wenn einer Route die Angabe fehlt. */
export function bindungErlaubt(bindung: TokenBindung, bezug: ModulBezug | undefined, request: FastifyRequest): boolean {
  return bezug === 'egal' || (typeof bezug === 'function' && bezug(request) === bindung.modul);
}
