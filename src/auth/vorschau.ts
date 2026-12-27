/**
 * „Ansicht als Rolle" (COPI-259, E6): eine Person mit dem Recht `rollen_verwalten` sieht das Cockpit, wie es eine Grundrolle oder
 * eine eigene Rolle sieht — nur lesend, höchstens eine Stunde, nie mit mehr Rechten als ihren eigenen.
 *
 *   * Das Cookie `__Host-cockpit-vorschau` hält das Ziel, den Ablauf und einen HMAC (`bestaetigung.ts`), gebunden an die Konto-ID.
 *     Ein fremdes, abgelaufenes oder verändertes Cookie gilt nicht und wird ignoriert.
 *   * `zugangLesenMitVorschau` ersetzt in der Zugang-Schicht `rolle`, `rechte`, `eigeneModule` und `modulRechte` (COPI-260) durch die der Ansicht, geschnitten
 *     mit dem, was die Person selbst hat und sieht. Ein Betreuer bleibt dabei Betreuer: ein Fachmodul sieht er nur mit der Freigabe
 *     des Kunden, auch wenn die Rolle es zeigen würde (Review Focus 2). Nicht-Betreuer nehmen die Grundrolle der Ansicht nur, wenn
 *     sie nicht höher ist als ihre eigene.
 *   * Gesperrt wird in `server/vorschau-sperre.ts`: jede Anfrage außer GET/HEAD (Review Focus 4).
 */
import { createHmac, randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { registryJeAnfrage } from '../server/registry-je-anfrage.js';
import { signaturPruefen, signieren } from './bestaetigung.js';
import type { RegistryStand } from '../module/manifest/registry.js';
import { kernRechteAus, modulRechteAus, modulRechteBerechnen, moduleAus, sichtbareModulKennungen, wirksameRolle, type EigeneRolle } from './eigene-rollen.js';
import { eigeneRollenLesen } from './eigene-rollen-speicher.js';
import {
  hatModulRecht,
  hatRecht,
  istVergebbareRolle,
  modulRechtTeile,
  kontoRolle,
  rechteBerechnen,
  ROLLE_BETREUER,
  ROLLE_DEFAULT,
  ROLLEN,
  ROLLEN_NAMEN,
  ROLLEN_RANG,
  type Recht,
  type VergebbareRolle,
  type Zugang,
  type ZugangLesen,
} from './berechtigung.js';

export type VorschauZiel = { art: 'grundrolle'; rolle: VergebbareRolle } | { art: 'eigene'; rolleId: number };

export const VORSCHAU_COOKIE = '__Host-cockpit-vorschau';
export const VORSCHAU_DAUER_MS = 60 * 60_000;

const ZWECK = 'vorschau';
const ZIEL_GRUNDROLLE = /^grundrolle:([a-z_]+)$/;
const ZIEL_EIGENE = /^eigene:([0-9]{1,15})$/;

/** Das Ziel als Text: Wert des Formularfelds `ziel` und Teil des Cookies. */
export function zielAlsText(ziel: VorschauZiel): string {
  return ziel.art === 'grundrolle' ? `grundrolle:${ziel.rolle}` : `eigene:${String(ziel.rolleId)}`;
}

/** Das Ziel aus dem Text; alles, was keines ist, ergibt `undefined`. */
export function zielAusText(wert: unknown): VorschauZiel | undefined {
  if (typeof wert !== 'string') {
    return undefined;
  }
  const rolle = ZIEL_GRUNDROLLE.exec(wert)?.[1];
  if (istVergebbareRolle(rolle)) {
    return { art: 'grundrolle', rolle };
  }
  const nummer = ZIEL_EIGENE.exec(wert)?.[1];
  return nummer === undefined ? undefined : { art: 'eigene', rolleId: Number(nummer) };
}

/** Der Schlüssel der Ansicht, abgeleitet vom Geheimnis der Instanz (Domänentrennung: nie der rohe Wert); ohne Geheimnis einer nur dieses Prozesses. */
export function vorschauGeheimnisAbleiten(geheimnis: string | undefined): string {
  return createHmac('sha256', geheimnis || randomBytes(32)).update('cockpit-vorschau').digest('hex');
}

const schluessel = (geheimnis: string): Uint8Array => Buffer.from(geheimnis, 'utf8');

/** Der Wert des Cookies (nicht der `Set-Cookie`-Kopf): `<Ziel>.<Ablauf in ms>.<HMAC>`. */
export function vorschauCookieBauen(ziel: VorschauZiel, benutzerId: string, geheimnis: string, jetzt: Date): string {
  const text = zielAlsText(ziel);
  const bis = jetzt.getTime() + VORSCHAU_DAUER_MS;
  return `${text}.${String(bis)}.${signieren(schluessel(geheimnis), ZWECK, [benutzerId, text], bis).toString('base64url')}`;
}

/** Das Ziel aus dem Wert des Cookies, wenn es für dieses Konto gilt und nicht abgelaufen ist; sonst `undefined`. */
export function vorschauCookieLesen(wert: string | undefined, benutzerId: string, geheimnis: string, jetzt: Date): VorschauZiel | undefined {
  const teile = wert?.split('.') ?? [];
  const [text, bis, token] = teile;
  if (teile.length !== 3 || text === undefined) {
    return undefined;
  }
  const ziel = zielAusText(text);
  return ziel !== undefined && signaturPruefen(schluessel(geheimnis), { bis, token }, ZWECK, [benutzerId, text], jetzt, VORSCHAU_DAUER_MS) ? ziel : undefined;
}

const COOKIE_ATTRIBUTE = 'Path=/; HttpOnly; Secure; SameSite=Lax';

/** Der `Set-Cookie`-Kopf, der die Vorschau beginnt. */
export function vorschauCookieKopf(wert: string): string {
  return `${VORSCHAU_COOKIE}=${wert}; Max-Age=${String(VORSCHAU_DAUER_MS / 1000)}; ${COOKIE_ATTRIBUTE}`;
}

/** Der `Set-Cookie`-Kopf, der die Vorschau beendet. */
export const VORSCHAU_COOKIE_LOESCHEN = `${VORSCHAU_COOKIE}=; Max-Age=0; ${COOKIE_ATTRIBUTE}`;

/** Der Wert des Vorschau-Cookies aus dem `Cookie`-Kopf der Anfrage. */
export function vorschauWertAusKopf(kopf: string | undefined): string | undefined {
  for (const teil of (kopf ?? '').split(';')) {
    const gleich = teil.indexOf('=');
    if (gleich > 0 && teil.slice(0, gleich).trim() === VORSCHAU_COOKIE) {
      return teil.slice(gleich + 1).trim();
    }
  }
  return undefined;
}


/** Wen die Person ansehen darf: Grundrollen höchstens auf ihrer Stufe, eigene Rollen der Instanz. Ohne `rollen_verwalten`: niemanden. */
export function vorschauZielErlaubt(zugang: Zugang, ziel: VorschauZiel, rollen: readonly EigeneRolle[]): boolean {
  const eigene = kontoRolle(zugang);
  if (!hatRecht(zugang, 'rollen_verwalten') || eigene === undefined) {
    return false;
  }
  return ziel.art === 'grundrolle' ? ROLLEN_RANG[ziel.rolle] <= ROLLEN_RANG[eigene] : rollen.some((rolle) => rolle.id === ziel.rolleId);
}

/** Die Grundrollen, die diese Person ansehen darf, für die Knöpfe der Seite Rollen. */
export function vorschauGrundrollen(zugang: Zugang): readonly { readonly wert: string; readonly name: string }[] {
  const eigene = kontoRolle(zugang);
  if (!hatRecht(zugang, 'rollen_verwalten') || eigene === undefined) {
    return [];
  }
  return ROLLEN.filter((rolle) => ROLLEN_RANG[rolle] <= ROLLEN_RANG[eigene]).map((rolle) => ({ wert: zielAlsText({ art: 'grundrolle', rolle }), name: ROLLEN_NAMEN[rolle] }));
}

/** Was eine Ansicht zeigt, bevor sie mit der Person geschnitten wird. */
export interface VorschauSicht {
  readonly name: string;
  /** Die Grundrolle, die die Ansicht für Nicht-Betreuer setzt (bei einer eigenen Rolle die niedrigste). */
  readonly rolle: VergebbareRolle;
  readonly rechte: ReadonlySet<Recht>;
  readonly module: ReadonlySet<string>;
  /** Die Modulrechte der Ansicht (`<modul>.<recht>`, COPI-260). */
  readonly modulRechte: ReadonlySet<string>;
}

const OHNE_MODULE: RegistryStand = { module: [], fehlerhafte: [] };

/** Die Sicht einer Grundrolle; ihre Modulrechte sind der Standard dieser Rolle (F4) für die Module der Registry `stand`. */
export function sichtGrundrolle(rolle: VergebbareRolle, stand: RegistryStand = OHNE_MODULE): VorschauSicht {
  const rechte = rechteBerechnen({ rolle, zweiterFaktorAktiv: true, betreiberInstanz: false });
  const modulRechte = modulRechteBerechnen({ angemeldet: true, zweiterFaktorAktiv: true, benutzerId: undefined, rolle, rechte }, [], stand);
  return { name: ROLLEN_NAMEN[rolle], rolle, rechte, module: new Set(), modulRechte };
}

/** Die Sicht einer eigenen Rolle: ihre Kernrechte und Module auf der niedrigsten Grundrolle (ohne Module, die nicht mehr aktiv sind, `wirksameRolle`). */
export function sichtEigeneRolle(rolle: EigeneRolle): VorschauSicht {
  return {
    name: rolle.name,
    rolle: ROLLE_DEFAULT,
    rechte: rechteBerechnen({ rolle: ROLLE_DEFAULT, zweiterFaktorAktiv: true, betreiberInstanz: false, zusatz: kernRechteAus([rolle]) }),
    module: moduleAus([rolle]),
    modulRechte: modulRechteAus([rolle]),
  };
}

/**
 * Der Zugang der Ansicht. Rechte und Modulrechte: die der Ansicht, geschnitten mit den eigenen. Module: die der Ansicht, geschnitten mit denen, die
 * die Person selbst sieht (`sichtbar`). Ein Betreuer bleibt Betreuer und bekommt nie `eigeneModule`: Fachmodule bleiben ihm ohne
 * Freigabe zu.
 */
export function vorschauZugang(zugang: Zugang, sicht: VorschauSicht, sichtbar: ReadonlySet<string>): Zugang {
  const betreuer = zugang.rolle === ROLLE_BETREUER;
  const eigeneRechte = zugang.rechte ?? new Set<Recht>();
  return {
    ...zugang,
    rolle: betreuer ? ROLLE_BETREUER : sicht.rolle,
    rechte: new Set([...sicht.rechte].filter((recht) => eigeneRechte.has(recht))),
    eigeneModule: new Set(betreuer ? [] : [...sicht.module].filter((kennung) => sichtbar.has(kennung))),
    // Modulrechte der Ansicht nur für Module, die die Person sieht, und nur solche, die sie selbst hat (COPI-260).
    modulRechte: new Set(
      [...sicht.modulRechte].filter((schluessel) => {
        const { modul, recht } = modulRechtTeile(schluessel);
        return sichtbar.has(modul) && hatModulRecht(zugang, modul, recht);
      }),
    ),
    vorschau: { name: sicht.name, rolle: sicht.rolle },
    modulGrenze: sichtbar,
  };
}

/** Je Anfrage einmal gelesen: Hook, Zugangsleser der Seite und Handler teilen sich die Abfragen. */
const sichten = new WeakMap<FastifyRequest, { readonly benutzerId: string; readonly sicht: Promise<{ readonly sicht: VorschauSicht; readonly sichtbar: ReadonlySet<string> } | undefined> }>();

async function sichtLesen(request: FastifyRequest, pool: pg.Pool, zugang: Zugang, ziel: VorschauZiel) {
  const rollen = ziel.art === 'eigene' ? await eigeneRollenLesen(pool) : [];
  if (!vorschauZielErlaubt(zugang, ziel, rollen)) {
    return undefined;
  }
  const stand = await registryJeAnfrage(request, pool);
  const sichtbar = sichtbareModulKennungen(stand, zugang);
  if (ziel.art === 'grundrolle') {
    return { sicht: sichtGrundrolle(ziel.rolle, stand), sichtbar };
  }
  const rolle = rollen.find((kandidat) => kandidat.id === ziel.rolleId);
  return rolle === undefined ? undefined : { sicht: sichtEigeneRolle(wirksameRolle(rolle, stand)), sichtbar };
}

/**
 * Die Zugang-Schicht der Ansicht als Rolle: ohne gültiges Cookie, ohne Sitzung samt zweitem Faktor oder ohne `rollen_verwalten`
 * bleibt der Zugang, wie er ist. Sie sitzt hinter der Rollen- und Vertretungsschicht (`zugangLesenMitEigenenRollen`): geschnitten
 * wird mit den Rechten, die die Person wirklich hat.
 */
export function zugangLesenMitVorschau(basis: ZugangLesen, pool: pg.Pool, geheimnis: string, jetzt: () => Date = () => new Date()): ZugangLesen {
  return async (request): Promise<Zugang> => {
    const zugang = await basis(request);
    const wert = vorschauWertAusKopf(request.headers.cookie);
    if (wert === undefined || !zugang.angemeldet || !zugang.zweiterFaktorAktiv || zugang.benutzerId === undefined) {
      return zugang;
    }
    const ziel = vorschauCookieLesen(wert, zugang.benutzerId, geheimnis, jetzt());
    if (ziel === undefined) {
      return zugang;
    }
    const bekannt = sichten.get(request);
    const gelesen = bekannt?.benutzerId === zugang.benutzerId ? bekannt.sicht : sichtLesen(request, pool, zugang, ziel);
    sichten.set(request, { benutzerId: zugang.benutzerId, sicht: gelesen });
    const ergebnis = await gelesen;
    return ergebnis === undefined ? zugang : vorschauZugang(zugang, ergebnis.sicht, ergebnis.sichtbar);
  };
}
