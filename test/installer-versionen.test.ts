/**
 * Die Suche nach neuen Versionen (COPI-261): welche Tags zählen (`src/installer/versionen.ts`) und wie sie von GitHub kommen
 * (`tagsHolen`), ohne Netz.
 */
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { PaketFehler, tagsHolen } from '../src/installer/paket.js';
import { neuesteVersion } from '../src/installer/versionen.js';

const QUELLE = { art: 'github', host: 'github.com', besitzer: 'beispiel', repo: 'modul', fremd: true } as const;
const ADRESSE = 'https://api.github.com/repos/beispiel/modul/git/matching-refs/tags/v';
const FREMDTEXT = 'FREMDTEXT <script>';

const refs = (...tags: string[]): Response => Response.json(tags.map((tag) => ({ ref: `refs/tags/${tag}`, object: { type: 'commit', sha: 'a'.repeat(40) } })));

describe('neuesteVersion', () => {
  it('findet 0.10.0 vor 0.9.0 und lässt fremde Tags und Vorabversionen liegen', () => {
    expect(neuesteVersion(['v0.9.0', 'v0.10.0', 'v1', 'vorlage-1', 'v2.0.0-rc.1'], '0.9.0')).toBe('0.10.0');
  });

  it('nennt nur eine echt neuere Version', () => {
    expect(neuesteVersion(['v1.0.0', 'v0.9.0'], '1.0.0')).toBeUndefined();
    expect(neuesteVersion([], '1.0.0')).toBeUndefined();
  });

  it('zählt Vorabversionen nur, wenn selbst eine installiert ist (H2)', () => {
    expect(neuesteVersion(['v2.0.0-rc.1'], '1.0.0')).toBeUndefined();
    expect(neuesteVersion(['v2.0.0-rc.1', 'v2.0.0-rc.2'], '2.0.0-rc.1')).toBe('2.0.0-rc.2');
    expect(neuesteVersion(['v2.0.0-rc.1', 'v2.0.0'], '2.0.0-rc.1')).toBe('2.0.0');
  });

  it.each(['1.1.0', 'V1.1.0', 'vv1.1.0', 'v=1.1.0', 'v1.1', 'v01.1.0', 'v1.1.0+build', 'v 1.1.0', 'v1.1.0 ', `v1.1.0-${'a'.repeat(100)}`])('ignoriert den Tag „%s“', (tag) => {
    expect(neuesteVersion([tag], '1.0.0-rc.1')).toBeUndefined();
  });

  it('nennt nichts, wenn die installierte Version keine ist', () => {
    expect(neuesteVersion(['v1.1.0'], 'unbekannt')).toBeUndefined();
  });
});

describe('tagsHolen', () => {
  const fehlerVon = async (antwort: () => Response | Promise<Response>): Promise<PaketFehler> => {
    const fehler: unknown = await tagsHolen(QUELLE, () => Promise.resolve(antwort())).then(
      () => undefined,
      (grund: unknown) => grund,
    );
    expect(fehler).toBeInstanceOf(PaketFehler);
    return fehler as PaketFehler;
  };

  it('bricht eine tröpfelnde Antwort an der Zeitgrenze ab', async () => {
    const server = http.createServer((_anfrage, antwort) => {
      antwort.writeHead(200, { 'content-type': 'application/json' });
      antwort.write('[');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const lokal = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;

    const lauf = tagsHolen(QUELLE, (_url, init) => fetch(lokal, init), 50);

    await expect(lauf).rejects.toThrow();
    server.closeAllConnections();
    server.close();
  }, 5_000);

  it('fragt genau eine Adresse, ohne Token und ohne Angaben zur Instanz, mit Zeitgrenze', async () => {
    const anfragen: { url: string; init: RequestInit | undefined }[] = [];
    const tags = await tagsHolen(QUELLE, (url, init) => {
      anfragen.push({ url: String(url), init });
      return Promise.resolve(refs('v1.0.0', 'v1.1.0'));
    });
    expect(tags).toEqual(['v1.0.0', 'v1.1.0']);
    expect(anfragen.map((anfrage) => anfrage.url)).toEqual([ADRESSE]);
    expect(anfragen[0]?.init?.headers).toEqual({ 'user-agent': 'cockpit-installer' });
    expect(anfragen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('nimmt ein Repo ohne passende Tags als leere Liste und überliest Einträge ohne Ref', async () => {
    await expect(tagsHolen(QUELLE, () => Promise.resolve(Response.json([])))).resolves.toEqual([]);
    await expect(tagsHolen(QUELLE, () => Promise.resolve(Response.json([null, 5, {}, { ref: 7 }, { ref: 'refs/heads/v9.0.0' }, { ref: 'refs/tags/v1.0.0' }])))).resolves.toEqual(['v1.0.0']);
  });

  it.each([
    ['403 ohne Kontingent', 403, { 'x-ratelimit-remaining': '0' }, /begrenzt gerade die Zahl der Anfragen/],
    ['429', 429, {}, /begrenzt gerade die Zahl der Anfragen/],
    ['404', 404, {}, /Das Repo beispiel\/modul wurde nicht gefunden oder nicht öffentlich\./],
    ['403', 403, {}, /Status 403/],
    ['500', 500, {}, /Status 500/],
  ])('nennt bei %s den Grund, ohne Text aus der Antwort', async (_name, status, headers, grund) => {
    const fehler = await fehlerVon(() => new Response(JSON.stringify({ message: FREMDTEXT }), { status, headers: headers as Record<string, string> }));
    expect(fehler.message).toMatch(grund);
    expect(fehler.message).not.toContain('FREMDTEXT');
  });

  it.each([
    ['über 1 MB', () => new Response(`[${' '.repeat(1024 * 1024)}]`), /Die Antwort von GitHub ist zu groß\./],
    ['kein JSON', () => new Response(FREMDTEXT), /nicht lesbar/],
    ['keine Liste', () => Response.json({ message: FREMDTEXT }), /nicht lesbar/],
  ])('endet bei einer Antwort %s mit Fehlertext', async (_name, antwort, grund) => {
    const fehler = await fehlerVon(antwort);
    expect(fehler.message).toMatch(grund);
    expect(fehler.message).not.toContain('FREMDTEXT');
  });

  it('meldet ein nicht erreichbares GitHub', async () => {
    const fehler = await fehlerVon(() => Promise.reject(new Error(FREMDTEXT)));
    expect(fehler.message).toMatch(/nicht erreichbar/);
    expect(fehler.message).not.toContain('FREMDTEXT');
  });
});
