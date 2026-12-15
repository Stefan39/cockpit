/**
 * Schreibt `schema/cockpit-modul.schema.json` aus dem zod-Schema des Manifests (COPI-258): `npm run manifest-schema`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { manifestJsonSchema } from '../src/module/manifest/json-schema.js';

const ziel = new URL('../schema/cockpit-modul.schema.json', import.meta.url);
mkdirSync(new URL('./', ziel), { recursive: true });
writeFileSync(ziel, `${JSON.stringify(manifestJsonSchema(), null, 2)}\n`);
