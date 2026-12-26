/**
 * Die Handbuch-PDFs am Release (COPI-262): der Job `handbuch` in release.yaml und die Prüfung der Dateien vor dem Hochladen.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { load } from 'js-yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pdfName } from '../scripts/handbuch-pdf.js';
import { TEILE } from '../scripts/handbuch/regeln.js';

interface Schritt {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}

interface Job {
  needs?: string | string[];
  if?: string;
  'runs-on': string;
  permissions?: Record<string, string>;
  steps: Schritt[];
}

const jobs = (datei: string): Record<string, Job> => (load(readFileSync(`.github/workflows/${datei}`, 'utf8')) as { jobs: Record<string, Job> }).jobs;
const nodeVersionen = (liste: readonly Job[]): unknown[] => liste.flatMap(({ steps }) => steps.filter(({ uses }) => uses?.startsWith('actions/setup-node@')).map((schritt) => schritt.with?.['node-version']));

describe('Release: Job für das Handbuch', () => {
  const alle = jobs('release.yaml');
  const handbuch = alle.handbuch as Job;
  const befehle = handbuch.steps.map(({ run }) => run ?? '');
  const stelle = (text: string): number => befehle.findIndex((befehl) => befehl.includes(text));

  it('läuft nur bei einer neuen Version und erst nach dem fertigen Release', () => {
    expect(handbuch.needs).toEqual(['version', 'veroeffentlichen']);
    expect(handbuch.if).toBe("needs.version.outputs.stand == 'neu'");
    expect(Object.values(alle).flatMap(({ needs }) => needs ?? [])).not.toContain('handbuch');
  });

  it('darf nur das Release ändern und gibt den Zugang erst dem Hochladen', () => {
    expect(handbuch['runs-on']).toBe('ubuntu-latest');
    expect(handbuch.permissions).toEqual({ contents: 'write' });
    expect(handbuch.steps[0]?.with).toMatchObject({ ref: '${{ github.sha }}', 'persist-credentials': false });
    expect(handbuch.steps.filter(({ env }) => env?.GH_TOKEN !== undefined)).toHaveLength(1);
    expect(handbuch.steps.at(-1)?.env?.GH_TOKEN).toBeDefined();
  });

  it('nutzt dasselbe Node wie die CI', () => {
    expect(new Set([...nodeVersionen([handbuch]), ...nodeVersionen(Object.values(jobs('ci.yaml')))]).size).toBe(1);
  });

  it('druckt, prüft und lädt dann hoch', () => {
    const folge = ['playwright install', 'npm run handbuch-pdf', 'handbuch-pdfs.sh', 'gh release upload'].map(stelle);
    expect(folge).not.toContain(-1);
    expect(folge).toEqual([...folge].sort((a, b) => a - b));
  });
});

describe('Release: Prüfung der Handbuch-PDFs', () => {
  let ordner = '';
  const anlegen = (name: string, inhalt = '%PDF-1.4\n'): void => writeFileSync(path.join(ordner, name), inhalt);
  const pruefen = () => {
    const { status, stdout, stderr } = spawnSync('sh', ['.github/scripts/handbuch-pdfs.sh', '2.15.0', ordner], { encoding: 'utf8' });
    return { status, stdout: stdout.trim(), stderr: stderr.trim() };
  };

  beforeEach(() => {
    ordner = mkdtempSync(path.join(tmpdir(), 'handbuch-release-'));
    TEILE.forEach((teil) => anlegen(pdfName(teil, '2.15.0')));
  });
  afterEach(() => {
    rmSync(ordner, { recursive: true, force: true });
  });

  it('nimmt genau die vier Teile in der Version des Releases', () => {
    expect(pruefen()).toEqual({ status: 0, stdout: 'Vier PDFs in Version 2.15.0', stderr: '' });
  });

  it('lehnt eine andere Version ab', () => {
    rmSync(path.join(ordner, pdfName('admin', '2.15.0')));
    anlegen(pdfName('admin', '2.14.0'));
    expect(pruefen()).toMatchObject({ status: 1, stderr: `Es fehlt: ${ordner}/cockpit-handbuch-admin-2.15.0.pdf` });
  });

  it('lehnt eine leere Datei ab', () => {
    anlegen(pdfName('admin', '2.15.0'), '');
    expect(pruefen()).toMatchObject({ status: 1, stderr: `Kein PDF: ${ordner}/cockpit-handbuch-admin-2.15.0.pdf` });
  });

  it('lehnt überzählige Dateien ab', () => {
    anlegen(pdfName('admin', '2.14.0'));
    expect(pruefen().stderr).toContain('es sind 5');
  });
});
