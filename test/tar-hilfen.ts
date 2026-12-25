/** Archive für die Tests des Installers (COPI-261), ohne Dateien und ohne Netz. */
import { gzipSync } from 'node:zlib';
import { Header, type HeaderData } from 'tar/core';

export interface Eintrag extends HeaderData {
  readonly path: string;
  readonly inhalt?: string | Uint8Array;
}

export function tarBlock(eintrag: Eintrag): Buffer {
  const { inhalt, ...kopf } = eintrag;
  const daten = Buffer.from(inhalt ?? '');
  const block = Buffer.alloc(512);
  new Header({ type: 'File', mode: 0o644, size: daten.length, ...kopf }).encode(block, 0);
  return Buffer.concat([block, daten, Buffer.alloc((512 - (daten.length % 512)) % 512)]);
}

/** Das gepackte Archiv eines Repos, wie GitHub und Forgejo es liefern: alles unter einem obersten Ordner. */
export function archivBauen(dateien: ReadonlyMap<string, Uint8Array>, ordner = 'modul'): Buffer {
  const bloecke = [...dateien].map(([pfad, inhalt]) => tarBlock({ path: `${ordner}/${pfad}`, inhalt }));
  return gzipSync(Buffer.concat([tarBlock({ path: `${ordner}/`, type: 'Directory' }), ...bloecke, Buffer.alloc(1024)]));
}
