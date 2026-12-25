/** Werkzeug für die Tests der Module mit Code (COPI-261): Pakete mit `code` und Schlüssel, die erst im Test entstehen. */
import { generateKeyPairSync, sign } from 'node:crypto';
import type { Paket } from '../src/installer/paket.js';
import { SIGNATUR_DATEI, summeOhneSignatur } from '../src/module/code/signatur.js';
import { KENNUNG, paketBauen, type PaketWunsch } from './installer-hilfen.js';

export const CODE = { api: 1, einstieg: 'code/index.mjs', ansichten: 'code/ansichten', stil: 'code/stil.css' };

const DATEIEN = {
  'code/index.mjs': 'export default {};\n',
  'code/ansichten/liste.eta': '<p>Liste</p>\n',
  'code/stil.css': 'p { margin: 0; }\n',
};

export function schluesselPaar(): { readonly privat: string; readonly oeffentlich: string } {
  const paar = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  return { privat: paar.privateKey, oeffentlich: paar.publicKey };
}

export interface CodeWunsch extends PaketWunsch {
  readonly quelle?: Paket['quelle'];
  readonly ohne?: string;
  readonly schema?: string;
}

export function codePaket({ quelle, ohne, schema = 'codemodul', ...wunsch }: CodeWunsch = {}): Paket {
  const vorlagen = Object.fromEntries(Object.entries(DATEIEN).filter(([pfad]) => pfad !== ohne).map(([pfad, text]) => [pfad, Buffer.from(text)]));
  const adresse = quelle === undefined ? {} : { quelle: `https://github.com/${quelle.besitzer}/${quelle.repo}` };
  const paket = paketBauen(schema, { ...wunsch, vorlagen, manifest: { code: CODE, ...adresse, ...wunsch.manifest } });
  return quelle === undefined ? paket : { ...paket, quelle };
}

/** Legt `cockpit-modul.sig` in das Paket, wie `modul-signieren` sie erzeugt. */
export function unterschreiben(paket: Paket, privat: string, text = `cockpit-modul\n${KENNUNG}\n${paket.version}\n${summeOhneSignatur(paket.roh)}`): Paket {
  const inhalt = Buffer.from(`${sign(null, Buffer.from(text), privat).toString('base64')}\n`);
  const roh = new Map([...paket.roh, [SIGNATUR_DATEI, inhalt]]);
  return { ...paket, roh, pfade: [...roh.keys()] };
}
