/** Der Dienst `cockpit-installer` in beiden Compose-Vorlagen (COPI-261): was er bekommt und vor allem, was nicht. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Dienst {
  readonly image: string;
  readonly command?: string[];
  readonly profiles?: string[];
  readonly environment: Record<string, string>;
  readonly volumes?: string[];
  readonly healthcheck?: { disable?: boolean };
  readonly exclude_from_hc?: boolean;
  readonly stop_grace_period?: string;
}

const lesen = (datei: string): string => readFileSync(`docker/${datei}`, 'utf8');
const dienste = (text: string): Record<string, Dienst> => (parse(text) as { services: Record<string, Dienst> }).services;

/** Der auskommentierte Block der Coolify-Vorlage, wie nach dem Einschalten. */
const eingeschaltet = (text: string): string => text.replace(/^ {2}# cockpit-installer:\n(?: {2}# .*\n)+/m, (block) => block.replace(/^ {2}# /gm, '  '));

describe.each<[string, () => string]>([
  ['compose.fragment.yaml', () => lesen('compose.fragment.yaml')],
  ['compose.coolify.yaml', () => eingeschaltet(lesen('compose.coolify.yaml'))],
])('%s', (_datei, text) => {
  const { cockpit, 'cockpit-installer': installer } = dienste(text());

  it('startet den Installer aus demselben Image mit eigenem Kommando, ohne Port', () => {
    expect(installer?.image).toBe(cockpit?.image);
    expect(installer?.command).toEqual(['node', 'dist/installer/index.js']);
    expect(Object.keys(installer ?? {})).not.toEqual(expect.arrayContaining(['ports']));
    expect(installer?.healthcheck).toEqual({ disable: true });
  });

  it('lässt dem Aufseher mehr Zeit als die 10 Sekunden, nach denen er das Cockpit beendet', () => {
    expect(cockpit?.stop_grace_period).toBe('20s');
  });

  it('teilt nur das Modulverzeichnis, im Cockpit nur lesend, und gibt keinem den Docker-Socket', () => {
    expect(cockpit?.volumes).toEqual(['cockpit-module:/module:ro']);
    expect(installer?.volumes).toEqual(['cockpit-module:/module']);
    expect([cockpit, installer].map((dienst) => dienst?.environment.COCKPIT_MODULVERZEICHNIS)).toEqual(['/module', '/module']);
    expect((parse(text()) as { volumes: object }).volumes).toEqual({ 'cockpit-module': null });
  });

  it('gibt dem Installer nur Datenbankzugänge und Modulverzeichnis, dem Cockpit nur den der Leserolle', () => {
    expect(Object.keys(installer?.environment ?? {}).sort()).toEqual(['COCKPIT_FREMDER_CODE', 'COCKPIT_INSTALLER_URL', 'COCKPIT_LESER_URL', 'COCKPIT_LIZENZSCHLUESSEL', 'COCKPIT_MODULVERZEICHNIS', 'COCKPIT_PRIVATE_QUELLE', 'DATABASE_URL', 'NODE_ENV']);
    expect(cockpit?.environment).toHaveProperty('COCKPIT_LESER_URL');
    expect(cockpit?.environment).not.toHaveProperty('COCKPIT_INSTALLER_URL');
  });

  it('gibt dem Cockpit die Adresse der privaten Quelle, nie den Lizenzschlüssel', () => {
    expect(cockpit?.environment).toHaveProperty('COCKPIT_PRIVATE_QUELLE');
    expect(JSON.stringify(cockpit)).not.toContain('LIZENZSCHLUESSEL');
  });
});

describe('ohne Einrichtung des Installers', () => {
  it('startet er nirgends: Profil im Fragment, auskommentiert bei Coolify', () => {
    expect(dienste(lesen('compose.fragment.yaml'))['cockpit-installer']?.profiles).toEqual(['installer']);
    expect(dienste(lesen('compose.coolify.yaml'))).not.toHaveProperty('cockpit-installer');
  });
});
