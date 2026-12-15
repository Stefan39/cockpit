import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { manifestJsonSchema } from '../src/module/manifest/json-schema.js';

describe('JSON-Schema des Modul-Manifests', () => {
  it('die eingecheckte Datei entspricht dem Schema im Code', () => {
    const datei = JSON.parse(readFileSync(new URL('../schema/cockpit-modul.schema.json', import.meta.url), 'utf8')) as unknown;
    expect(datei).toEqual(manifestJsonSchema());
  });

  it('trägt Kennung und Titel', () => {
    const schema = manifestJsonSchema();
    expect(schema['$id']).toBe('https://github.com/Stefan39/cockpit/schema/cockpit-modul.schema.json');
    expect(schema['title']).toBe('Cockpit-Modul-Manifest');
  });
});
