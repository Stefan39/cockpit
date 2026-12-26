/**
 * Gemeinsames der Tests zur Bestätigung in der Aktion (COPI-277): eine Sitzung eines bestimmten Alters über die echte Anmeldung
 * und das Siegel auf der Bestätigungsseite.
 */
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { expect } from 'vitest';
import { SITZUNGS_COOKIE_NAME } from '../src/auth/konfiguration.js';
import { cookieKopf, formular, FORMULAR_KOPF } from './hilfen.js';
import type { SoftwareAuthenticator } from './webauthn-authenticator.js';

export const SEITE_BESTAETIGEN = 'Bitte bestätigen Sie, dass Sie es sind';

export interface Anmeldung {
  readonly app: FastifyInstance;
  readonly pool: pg.Pool;
  readonly geraet: SoftwareAuthenticator;
  readonly email: string;
  readonly passwort: string;
  readonly basisUrl: string;
}

/** Setzt das Alter der Sitzung, die dieser Cookie-Kopf trägt. */
export async function sitzungAltern(pool: pg.Pool, cookie: string, minuten: number): Promise<void> {
  const wert = cookie.split('; ').find((teil) => teil.startsWith(`${SITZUNGS_COOKIE_NAME}=`))?.slice(SITZUNGS_COOKIE_NAME.length + 1) ?? '';
  const ergebnis = await pool.query('UPDATE cockpit.session SET "createdAt" = $2 WHERE token = $1', [
    decodeURIComponent(wert).split('.')[0],
    new Date(Date.now() - minuten * 60_000),
  ]);
  expect(ergebnis.rowCount).toBe(1);
}

/** Eine neue Sitzung (Passwort und Passkey), so alt wie verlangt; liefert ihren Cookie-Kopf. */
export async function sitzungOeffnen({ app, pool, geraet, email, passwort, basisUrl }: Anmeldung, alterMinuten: number): Promise<string> {
  const schritt = await app.inject({ method: 'POST', url: '/anmelden', headers: FORMULAR_KOPF, payload: formular({ email, passwort }) });
  const zwischen = cookieKopf(schritt.headers['set-cookie']);
  const optionen = await app.inject({ method: 'POST', url: '/anmelden/passkey/optionen', headers: { ...FORMULAR_KOPF, cookie: zwischen }, payload: '' });
  const antwort = await app.inject({
    method: 'POST',
    url: '/anmelden/passkey/pruefen',
    headers: { ...FORMULAR_KOPF, cookie: zwischen },
    payload: formular({ antwort: JSON.stringify(geraet.signieren(optionen.json<PublicKeyCredentialRequestOptionsJSON>(), basisUrl)) }),
  });
  expect(antwort.headers.location).toBe('/');
  const cookie = cookieKopf(antwort.headers['set-cookie']);
  await sitzungAltern(pool, cookie, alterMinuten);
  return cookie;
}

/** Das Siegel auf der Bestätigungsseite; leer, wenn die Antwort keine ist. */
export const siegelAus = (html: string): string => /name="__bestaetigung" value="([^"]+)"/.exec(html)?.[1] ?? '';
