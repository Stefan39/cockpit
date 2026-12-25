/**
 * Das Manifest-Schema als JSON-Schema (COPI-258): für Editoren (Vorschläge und Prüfung in `cockpit-modul.yaml`) und
 * für Modul-Autoren außerhalb von TypeScript. Quelle ist immer das zod-Schema in `schema.ts`; die eingecheckte Datei
 * `schema/cockpit-modul.schema.json` entsteht mit `npm run manifest-schema`, ein Test hält beide gleich.
 *
 * Die Querprüfungen (Rechte, Eindeutigkeit, Standardgrößen, Secrets ohne Standardwert) lassen sich in JSON-Schema nicht
 * ausdrücken und gelten nur im Kern; das Schema nennt sie in `description`.
 */
import * as z from 'zod';
import { MANIFEST_SCHEMA } from './schema.js';

export const MANIFEST_SCHEMA_ID = 'https://github.com/Stefan39/cockpit/schema/cockpit-modul.schema.json';

const QUERPRUEFUNGEN =
  'Weitere Regeln prüft der Kern beim Einspielen, JSON-Schema kann sie nicht ausdrücken: Kennungen je Liste ' +
  'eindeutig, Rechte müssen existieren, Menüpfade unter /module/<kennung>, Standardgröße nicht kleiner als das ' +
  'Minimum, Einstellungen vom Typ „auswahl“ brauchen optionen, Secrets haben keinen Standardwert, höchstens ' +
  'ein Agent mit datenbank, die Schwere ' +
  '„sicherheit“ ist dem Kern vorbehalten, code.einstieg endet auf .mjs und code.stil auf .css; ohne ansicht ist ' +
  'code.rollen Pflicht und migrationen, widgets und agenten mit datenbank sind nicht möglich, mit ansicht gibt es kein code.rollen.';

/** Das JSON-Schema des Manifests; deterministisch, damit der Vergleich mit der eingecheckten Datei trägt. */
export function manifestJsonSchema(): Record<string, unknown> {
  const erzeugt = z.toJSONSchema(MANIFEST_SCHEMA, { target: 'draft-2020-12', io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  const { $schema, ...rest } = erzeugt;
  return {
    $schema,
    $id: MANIFEST_SCHEMA_ID,
    title: 'Cockpit-Modul-Manifest',
    description: QUERPRUEFUNGEN,
    ...rest,
  };
}
