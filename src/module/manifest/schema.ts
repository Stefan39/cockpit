/**
 * Das Modul-Manifest (COPI-258, Cockpit 2.0, Etappe 1): die Selbstbeschreibung eines Moduls in einer Datei
 * `cockpit-modul.yaml`. Es bündelt, was ein Modul dem Cockpit gibt — Gruppe und Menüeinträge, Widgets für die Übersicht,
 * Einstellungen, eigene Rechte, Agenten-Vorlagen, Ereignisse, Fachmigrationen und optional den bisherigen
 * `cockpit:`-Block als `ansicht` (`block.ts`).
 *
 * Reine Funktionen ohne Datenbank und ohne Dateisystem: ein Objekt (oder YAML-Text) hinein, ein geprüftes
 * `ModulManifest` oder ein deutscher Grund heraus. Wie beim Block gilt `strict`: ein unbekanntes Feld ist ein Fehler,
 * kein stilles Ignorieren.
 *
 * **Keine Secrets im Manifest.** Eine Einstellung vom Typ `secret` hat nie einen `standard`; der Wert kommt zur
 * Laufzeit vom Betreiber, nie aus dem Paket.
 *
 * **Code** (COPI-261): `code` nennt, was ein Modul an eigenem Code mitbringt. Hier wird nur die Angabe geprüft; ob die
 * Dateien da sind und der Code erlaubt ist, prüft der Installer (`installer/paket.ts`, `code/signatur.ts`).
 *
 * **Manifest oder Block.** `istManifestDokument` unterscheidet beide am obersten Schlüssel `manifest: 1`; ein Block
 * trägt ihn nie (`block.ts` kennt das Feld nicht, ein Block mit `manifest` wäre dort ein unbekanntes Feld).
 */
import * as z from 'zod';
import { parse as yamlParsen } from 'yaml';
import { satisfies as semverErfuellt, valid as semverGueltig, validRange as semverBereichGueltig } from 'semver';
import { ALLE_ROLLEN, RECHTE } from '../../auth/berechtigung.js';
import { ANSICHT_KENNZAHLEN, BEZEICHNER, blockRechte, DOMAIN_LISTE_ERWARTET, domainListe, domainVerweise, kundenrolleFehlt, MODUL_ARTEN, MODULRECHT_KENNUNG, MODULRECHT_KENNUNG_TEXT, modulBlockPruefen } from '../block.js';
import { KERN_KENNUNG } from './kern.js';
import { paketPfad } from '../modul-vorlagen.js';

/** Die Fassung des Manifest-Formats; ein anderes `manifest:` kennt dieser Kern nicht. */
export const MANIFEST_FORMAT = 1;

/** Die Typen einer Einstellung; `secret` hat nie einen Standardwert. */
export const EINSTELLUNG_TYPEN = ['text', 'url', 'zahl', 'auswahl', 'schalter', 'secret'] as const;

/** Die Schweren eines Ereignisses; `sicherheit` ist dem Kern vorbehalten, ein Modul darf sie nicht melden. */
export const EREIGNIS_SCHWEREN = ['info', 'achtung', 'stoerung', 'sicherheit'] as const;

/** Die Rasterfelder (Breite x Höhe) eines Widgets auf der Übersicht. */
export const WIDGET_GROESSEN = ['1x1', '2x1', '3x1', '1x2', '2x2', '3x2'] as const;

/** Kennung wie `modul_kennung_form` (Migration 0028) und `block.ts`. */
const KENNUNG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const AGENT_KENNUNG = /^[a-z0-9][a-z0-9_.-]{0,62}$/;
const VIEW_NAME = /^v_modul_[a-z0-9_]{1,55}$/;

/** Die Meldung, wenn ein Modul die Kennung des Kerns trägt (Manifest und Block). */
export const KERN_KENNUNG_MELDUNG = `Die Kennung „${KERN_KENNUNG}“ gehört dem Kern, ein Modul darf sie nicht tragen.`;

const KENNUNG_TEXT = 'erwartet: Kleinbuchstaben, Ziffern und „-“, beginnt mit Buchstabe oder Ziffer, höchstens 63 Zeichen.';

function text(min: number, max: number): z.ZodString {
  return z.string().trim().min(min).max(max);
}

/** Eine SemVer-Version ohne Vorsatz und ohne Build-Angabe. */
export function istSemver(wert: string): boolean {
  return semverGueltig(wert) === wert;
}

/** Ein relativer Pfad im Paket: nicht absolut, ohne `\`, ohne Segment `..`. */
const RELATIVER_PFAD = z
  .string()
  .min(1)
  .max(200)
  .refine((pfad) => !pfad.startsWith('/') && !pfad.includes('\\') && !pfad.split('/').includes('..'), {
    message: 'erwartet: ein relativer Pfad im Paket, ohne „..“, ohne führenden „/“.',
  });

/** Die Fassung der Kern-API, gegen die ein Modul mit Code geschrieben ist. */
export const KERN_API = 1;

const KERN_API_MELDUNG = 'Diese Fassung der Kern-API kennt das Cockpit nicht.';

/** Ein Pfad in `code` steht so da, wie die Datei im Archiv heißt: wer ihn liest, muss ihn nicht erst glätten. */
const CODE_PFAD = RELATIVER_PFAD.refine((pfad) => paketPfad(pfad) === pfad, { message: 'erwartet: ein Pfad ohne „.“ und ohne leere Teile (auch ohne „/“ am Ende).' });

function pfadAuf(endung: string) {
  return CODE_PFAD.refine((pfad) => pfad.endsWith(endung), { message: `erwartet: ein Pfad auf ${endung}` });
}

const CODE_SCHEMA = z.strictObject({
  api: z.literal(KERN_API, { error: (issue) => (issue.input === undefined ? `fehlt, erwartet: ${String(KERN_API)}.` : KERN_API_MELDUNG) }),
  einstieg: pfadAuf('.mjs'),
  ansichten: CODE_PFAD.optional(),
  stil: pfadAuf('.css').optional(),
  // Wer Seiten und Menü sieht, wenn keine `ansicht` mit `rollen` da ist (COPI-261, H5); neben `ansicht` nicht erlaubt.
  rollen: z.array(z.enum(ALLE_ROLLEN)).min(1).optional(),
  // Lesefunktionen des Kerns, die der Code bekommt (H6); die Prüfseite nennt sie.
  liest: z.array(z.enum(['pipeline'])).min(1).optional(),
});

/** Die Quelle des Moduls: eine https- oder git+https-Adresse. */
const QUELLE = z.string().refine(
  (wert) => {
    try {
      return ['https:', 'git+https:'].includes(new URL(wert).protocol);
    } catch {
      return false;
    }
  },
  { message: 'erwartet: eine Adresse mit https: oder git+https:.' },
);

const GRUPPE_SCHEMA = z.strictObject({
  kennung: z.string().regex(KENNUNG, KENNUNG_TEXT),
  name: text(1, 30),
});

export type ManifestGruppe = z.infer<typeof GRUPPE_SCHEMA>;

const MENUE_SCHEMA = z.strictObject({
  kennung: z.string().regex(KENNUNG, KENNUNG_TEXT),
  text: text(1, 40),
  // Ob der Pfad zum Modul gehört, prüft das Manifest (die Modulkennung steht erst dort).
  pfad: z.string().max(200),
  recht: z.string().optional(),
  badge: z.boolean().optional(),
});

export type ManifestMenueEintrag = z.infer<typeof MENUE_SCHEMA>;

const EINSTELLUNG_SCHEMA = z.strictObject({
  kennung: z.string().regex(KENNUNG, KENNUNG_TEXT),
  label: text(1, 80),
  typ: z.enum(EINSTELLUNG_TYPEN),
  pflicht: z.boolean().optional(),
  standard: z.union([z.string(), z.number(), z.boolean()]).optional(),
  optionen: z.array(text(1, 80)).min(1).max(50).optional(),
});

export type ManifestEinstellung = z.infer<typeof EINSTELLUNG_SCHEMA>;

const SPALTENNAME = z.string().regex(BEZEICHNER, 'erwartet: ein Spaltenname aus Kleinbuchstaben, Ziffern und „_“, der nicht mit einer Ziffer beginnt, höchstens 63 Zeichen.');

/** Die Quelle eines Widgets: die View, dazu die Spalte fürs Konto und die für den Verweis auf die Detailseite (COPI-260). */
const WIDGET_QUELLE = z.strictObject({
  view: z.string().regex(VIEW_NAME, 'erwartet: v_modul_ und 1 bis 55 Kleinbuchstaben, Ziffern oder „_“.'),
  konto: SPALTENNAME.optional(),
  verweis: SPALTENNAME.optional(),
});

const WIDGET_SCHEMA = z.strictObject({
  kennung: z.string().regex(KENNUNG, KENNUNG_TEXT),
  titel: text(1, 60),
  groessen: z.strictObject({ min: z.enum(WIDGET_GROESSEN), standard: z.enum(WIDGET_GROESSEN) }),
  recht: z.string().optional(),
  quelle: WIDGET_QUELLE,
  einstellungen: z.array(EINSTELLUNG_SCHEMA).optional(),
});

export type ManifestWidget = z.infer<typeof WIDGET_SCHEMA>;

const RECHT_SCHEMA = z.strictObject({
  kennung: z.string().regex(MODULRECHT_KENNUNG, MODULRECHT_KENNUNG_TEXT),
  name: text(1, 60),
  beschreibung: text(1, 200),
});

export type ManifestRecht = z.infer<typeof RECHT_SCHEMA>;

const AGENT_SCHEMA = z.strictObject({
  kennung: z.string().regex(AGENT_KENNUNG, 'erwartet: Kleinbuchstaben, Ziffern, „_“, „.“ und „-“, höchstens 63 Zeichen.'),
  name: text(1, 40),
  zweck: text(1, 200),
  vorlagen: z.array(RELATIVER_PFAD).max(20).optional(),
  // Ob der Agent eine Datenbankrolle `<schema>_agent` bekommt (COPI-261); es gibt nur eine je Modul.
  datenbank: z.boolean().optional(),
});

export type ManifestAgent = z.infer<typeof AGENT_SCHEMA>;

const EREIGNIS_SCHEMA = z.strictObject({
  kennung: z.string().regex(KENNUNG, KENNUNG_TEXT),
  name: text(1, 60),
  schwere: z.enum(EREIGNIS_SCHWEREN),
  recht: z.string().optional(),
});

export type ManifestEreignis = z.infer<typeof EREIGNIS_SCHEMA>;

/** Eine Fähigkeit, mit der andere Module dieses beauftragen können (COPI-260): `an: <modul>.<kennung>` in deren `auftraege`. */
const FAEHIGKEIT_SCHEMA = z.strictObject({
  kennung: z.string().regex(KENNUNG, KENNUNG_TEXT),
  name: text(1, 60),
});

/** Der optionale `cockpit:`-Block als `ansicht`: geprüft von `modulBlockPruefen`, mit dessen Grund bei Fehlern. */
const ANSICHT_SCHEMA = z.unknown().transform((daten, ctx) => {
  const ergebnis = modulBlockPruefen(daten);
  if (!ergebnis.ok) {
    ctx.addIssue({ code: 'custom', message: ergebnis.grund });
    return z.NEVER;
  }
  return ergebnis.block;
});

export const MANIFEST_SCHEMA = z
  .strictObject({
    manifest: z.literal(MANIFEST_FORMAT),
    kennung: z.string().regex(KENNUNG, KENNUNG_TEXT),
    name: text(1, 40),
    version: z.string().refine(istSemver, { message: 'erwartet: eine SemVer-Version wie „1.0.0“.' }),
    lizenz: text(1, 60),
    herausgeber: text(1, 80),
    quelle: QUELLE.optional(),
    kern: z.string().min(1).refine((wert) => semverBereichGueltig(wert) !== null, { message: 'erwartet: ein SemVer-Bereich wie „>=1.9.0“.' }),
    art: z.enum(MODUL_ARTEN).default('fach'),
    gruppe: GRUPPE_SCHEMA,
    menue: z.array(MENUE_SCHEMA),
    widgets: z.array(WIDGET_SCHEMA),
    einstellungen: z.array(EINSTELLUNG_SCHEMA),
    rechte: z.array(RECHT_SCHEMA),
    agenten: z.array(AGENT_SCHEMA),
    ereignisse: z.array(EREIGNIS_SCHEMA),
    bietet: z.array(FAEHIGKEIT_SCHEMA).max(10).optional(),
    migrationen: RELATIVER_PFAD.optional(),
    ansicht: ANSICHT_SCHEMA.optional(),
    code: CODE_SCHEMA.optional(),
  })
  .superRefine((manifest, ctx) => {
    const melden = (pfad: (string | number)[], message: string): void => {
      ctx.addIssue({ code: 'custom', path: pfad, message });
    };
    if (manifest.kennung === KERN_KENNUNG) {
      melden(['kennung'], KERN_KENNUNG_MELDUNG);
    }
    if (manifest.ansicht !== undefined && manifest.ansicht.kennung !== manifest.kennung) {
      melden(['ansicht', 'kennung'], `Die Kennung des Blocks („${manifest.ansicht.kennung}“) muss der des Manifests („${manifest.kennung}“) gleichen.`);
    }
    const ansichtArt = manifest.ansicht?.art ?? 'fach';
    if (manifest.ansicht !== undefined && ansichtArt !== manifest.art) {
      melden(['ansicht', 'art'], `Die Art der ansicht („${ansichtArt}“) muss der des Manifests („${manifest.art}“) gleichen.`);
    }
    manifest.rechte.forEach((recht, stelle) => {
      if ((RECHTE as readonly string[]).includes(recht.kennung)) {
        melden(['rechte', stelle, 'kennung'], `Die Kennung „${recht.kennung}“ ist ein Kernrecht und kann nicht neu deklariert werden.`);
      }
    });
    const bekannteRechte = new Set<string>([...RECHTE, ...manifest.rechte.map((recht) => recht.kennung)]);
    const rechtPruefen = (liste: string, stelle: number, recht: string | undefined): void => {
      if (recht !== undefined && !bekannteRechte.has(recht)) {
        melden([liste, stelle, 'recht'], `Das Recht „${recht}“ ist weder ein Kernrecht noch in rechte deklariert.`);
      }
    };
    const kennungGueltig = KENNUNG.test(manifest.kennung);
    manifest.menue.forEach((eintrag, stelle) => {
      if (kennungGueltig && !menuePfadGueltig(eintrag.pfad, manifest.kennung)) {
        melden(['menue', stelle, 'pfad'], `erwartet: /module/${manifest.kennung}, gefolgt von Segmenten aus Kleinbuchstaben, Ziffern und „-“.`);
      }
      rechtPruefen('menue', stelle, eintrag.recht);
    });
    manifest.widgets.forEach((widget, stelle) => {
      rechtPruefen('widgets', stelle, widget.recht);
      groessePruefen(widget, stelle, melden);
      einstellungenPruefen(widget.einstellungen ?? [], ['widgets', stelle, 'einstellungen'], melden);
      if (widget.quelle?.verweis !== undefined && manifest.ansicht?.ansicht === ANSICHT_KENNZAHLEN) {
        melden(['widgets', stelle, 'quelle', 'verweis'], 'nicht bei ansicht: kennzahlen möglich: dort gibt es keine Detailseiten.');
      }
    });
    manifest.ereignisse.forEach((ereignis, stelle) => {
      rechtPruefen('ereignisse', stelle, ereignis.recht);
      if (ereignis.schwere === 'sicherheit') {
        melden(['ereignisse', stelle, 'schwere'], 'Die Schwere „sicherheit“ ist dem Kern vorbehalten.');
      }
    });
    einstellungenPruefen(manifest.einstellungen, ['einstellungen'], melden);
    agentenRollePruefen(manifest.agenten, melden);
    ohneAnsichtPruefen(manifest, melden);
    eingriffRechtePruefen(manifest, melden);
    domainEinstellungenPruefen(manifest, melden);
    for (const liste of ['menue', 'widgets', 'rechte', 'agenten', 'ereignisse', 'bietet'] as const) {
      eindeutigPruefen(manifest[liste] ?? [], [liste], melden);
    }
  });

/** Der Pfad ist `/module/<kennung>` oder darunter, jedes weitere Segment aus Kleinbuchstaben, Ziffern und „-“. */
function menuePfadGueltig(pfad: string, kennung: string): boolean {
  const basis = `/module/${kennung}`;
  if (pfad === basis) {
    return true;
  }
  return pfad.startsWith(`${basis}/`) && pfad.slice(basis.length + 1).split('/').every((segment) => /^[a-z0-9-]+$/.test(segment));
}

type Melden = (pfad: (string | number)[], message: string) => void;

/** Jedes Recht, das ein Eingriff der `ansicht` verlangt (`blockRechte`), ist ein in `rechte` deklariertes Modulrecht (COPI-260, E4). */
function eingriffRechtePruefen(manifest: { readonly rechte: readonly ManifestRecht[]; readonly ansicht?: Parameters<typeof blockRechte>[0] | undefined }, melden: Melden): void {
  const deklariert = new Set(manifest.rechte.map((recht) => recht.kennung));
  for (const { pfad, recht } of blockRechte(manifest.ansicht ?? {})) {
    if (!deklariert.has(recht)) {
      melden(['ansicht', ...pfad], `Das Modulrecht „${recht}“ ist nicht in rechte deklariert.`);
    }
  }
}

/** `domains_aus` nennt eine Text-Einstellung des Moduls, deren `standard` (falls vorhanden) selbst eine Domain-Liste ist. */
function domainEinstellungenPruefen(
  manifest: { readonly einstellungen: readonly ManifestEinstellung[]; readonly ansicht?: Parameters<typeof domainVerweise>[0] | undefined },
  melden: Melden,
): void {
  for (const { pfad, einstellung } of domainVerweise(manifest.ansicht ?? {})) {
    const stelle = manifest.einstellungen.findIndex((feld) => feld.kennung === einstellung);
    const feld = manifest.einstellungen[stelle];
    if (feld?.typ !== 'text') {
      melden(['ansicht', ...pfad], `„${einstellung}“ muss eine Einstellung vom Typ „text“ sein, die unter einstellungen deklariert ist.`);
    } else if (feld.standard !== undefined && domainListe(feld.standard) === undefined) {
      melden(['einstellungen', stelle, 'standard'], `${DOMAIN_LISTE_ERWARTET}.`);
    }
  }
}

const NUR_MIT_ANSICHT = 'nur mit ansicht möglich: ein Modul ohne ansicht hat kein Datenbankschema und keine Views.';

/**
 * Ein Modul mit Code darf ohne `ansicht` kommen (COPI-261, H5). Dann sagt `code.rollen`, wer es sieht, und alles, was Schema oder View
 * braucht, fehlt. Neben `ansicht` gelten deren `rollen`, `code.rollen` wäre eine zweite, unwirksame Angabe.
 */
function ohneAnsichtPruefen(
  manifest: {
    readonly art: (typeof MODUL_ARTEN)[number];
    readonly ansicht?: unknown;
    readonly code?: { readonly rollen?: Parameters<typeof kundenrolleFehlt>[0]['rollen'] | undefined } | undefined;
    readonly migrationen?: string | undefined;
    readonly widgets: readonly unknown[];
    readonly agenten: readonly { readonly datenbank?: boolean | undefined }[];
  },
  melden: Melden,
): void {
  const { code } = manifest;
  if (code === undefined) {
    return;
  }
  if (manifest.ansicht !== undefined) {
    if (code.rollen !== undefined) {
      melden(['code', 'rollen'], 'nur ohne ansicht möglich: mit ansicht gelten deren rollen.');
    }
    return;
  }
  if (code.rollen === undefined) {
    melden(['code', 'rollen'], 'fehlt: ohne ansicht sagt code.rollen, wer das Modul sieht.');
  } else {
    const ohneKunde = kundenrolleFehlt({ art: manifest.art, rollen: code.rollen });
    if (ohneKunde !== undefined) {
      melden(['code', 'rollen'], ohneKunde);
    }
  }
  if (manifest.migrationen !== undefined) {
    melden(['migrationen'], NUR_MIT_ANSICHT);
  }
  if (manifest.widgets.length > 0) {
    melden(['widgets'], NUR_MIT_ANSICHT);
  }
  manifest.agenten.forEach((agent, stelle) => {
    if (agent.datenbank === true) {
      melden(['agenten', stelle, 'datenbank'], NUR_MIT_ANSICHT);
    }
  });
}

/** Höchstens ein Agent mit `datenbank: true`: es gibt nur die eine Rolle `<schema>_agent`. */
function agentenRollePruefen(agenten: readonly { readonly datenbank?: boolean | undefined }[], melden: Melden): void {
  const mitRolle = agenten.flatMap((agent, stelle) => (agent.datenbank === true ? [stelle] : []));
  for (const stelle of mitRolle.slice(1)) {
    melden(['agenten', stelle, 'datenbank'], 'höchstens ein Agent je Modul bekommt eine Datenbankrolle.');
  }
}

/** Jede Kennung einer Liste nur einmal. */
function eindeutigPruefen(eintraege: readonly { readonly kennung: string }[], pfad: (string | number)[], melden: Melden): void {
  const gesehen = new Set<string>();
  eintraege.forEach((eintrag, stelle) => {
    if (gesehen.has(eintrag.kennung)) {
      melden([...pfad, stelle, 'kennung'], `Die Kennung „${eintrag.kennung}“ kommt mehrfach vor.`);
    }
    gesehen.add(eintrag.kennung);
  });
}

/** Die Breite und die Höhe der Standardgröße dürfen nicht unter dem Minimum liegen. */
function groessePruefen(widget: ManifestWidget, stelle: number, melden: Melden): void {
  const [minBreite, minHoehe] = widget.groessen.min.split('x').map(Number);
  const [breite, hoehe] = widget.groessen.standard.split('x').map(Number);
  if ((breite ?? 0) < (minBreite ?? 0) || (hoehe ?? 0) < (minHoehe ?? 0)) {
    melden(['widgets', stelle, 'groessen', 'standard'], `Die Standardgröße „${widget.groessen.standard}“ darf nicht kleiner sein als das Minimum „${widget.groessen.min}“.`);
  }
}

/** Regeln je Einstellung: `optionen` nur und Pflicht bei `auswahl`, `standard` nie bei `secret`, Kennungen eindeutig. */
function einstellungenPruefen(einstellungen: readonly ManifestEinstellung[], pfad: (string | number)[], melden: Melden): void {
  eindeutigPruefen(einstellungen, pfad, melden);
  einstellungen.forEach((einstellung, stelle) => {
    const hier = [...pfad, stelle];
    if (einstellung.typ === 'auswahl' && einstellung.optionen === undefined) {
      melden([...hier, 'optionen'], `fehlt: die Einstellung „${einstellung.kennung}“ ist eine Auswahl und braucht optionen.`);
    }
    if (einstellung.typ !== 'auswahl' && einstellung.optionen !== undefined) {
      melden([...hier, 'optionen'], `nur beim Typ „auswahl“ möglich (Einstellung „${einstellung.kennung}“).`);
    }
    if (einstellung.typ === 'secret' && einstellung.standard !== undefined) {
      melden([...hier, 'standard'], `Die Einstellung „${einstellung.kennung}“ ist ein Secret und darf keinen Standardwert tragen.`);
    }
    if (einstellung.typ === 'auswahl' && einstellung.optionen !== undefined && einstellung.standard !== undefined && !einstellung.optionen.includes(String(einstellung.standard))) {
      melden([...hier, 'standard'], `Der Standardwert der Einstellung „${einstellung.kennung}“ muss eine der optionen sein.`);
    }
  });
}

export type ModulManifest = z.infer<typeof MANIFEST_SCHEMA>;

export type ManifestErgebnis = { readonly ok: true; readonly manifest: ModulManifest } | { readonly ok: false; readonly grund: string };

/** Die Beschreibung einer Regel, die keine eigene Meldung trägt: aus dem Code des Issues, auf Deutsch. */
function standardMeldung(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case 'invalid_type':
      return `falscher Typ, erwartet: ${issue.expected}.`;
    case 'invalid_value':
      return `erwartet: ${issue.values.map(String).join(', ')}.`;
    case 'too_small':
    case 'too_big':
      return 'Länge oder Wert außerhalb der erlaubten Grenzen.';
    case 'invalid_format':
      return 'Format ungültig.';
    default:
      return 'ungültig.';
  }
}

/** Ein Fehlertext aus einem `ZodError` im Stil von `block.ts`: `<pfad>: <meldung>`, sortiert und ohne Dopplungen. */
function fehlerBeschreiben(fehler: z.ZodError): string {
  const teile = new Set<string>();
  for (const issue of fehler.issues) {
    const pfad = issue.path.join('.');
    if (issue.path[0] === 'manifest') {
      // Vor jeder Heuristik: ein falsches `manifest:` ist immer eine Formatfrage, nie ein Typfehler.
      teile.add(`manifest: unbekanntes Manifest-Format, dieser Kern liest nur Format ${MANIFEST_FORMAT}.`);
      continue;
    }
    if (issue.code === 'unrecognized_keys') {
      for (const name of issue.keys) {
        teile.add(pfad === '' ? `unbekanntes Feld „${name}“` : `${pfad}.${name}: unbekanntes Feld`);
      }
      continue;
    }
    // Eigene Meldungen (`custom`, `refine`, eigener Text an `regex`) stehen im Wortlaut; die englischen Standardtexte von zod nie.
    const eigen = issue.code === 'custom' || pfad === 'code.api' || (issue.code === 'invalid_format' && issue.message !== undefined && /[„“]|erwartet/.test(issue.message));
    const meldung = eigen ? issue.message : standardMeldung(issue);
    teile.add(pfad === '' ? meldung : `${pfad}: ${meldung}`);
  }
  return [...teile].sort().join('; ');
}

/** Prüft ein geparstes Dokument gegen das Manifest-Schema; reine Objektprüfung (für die Schema-Tests). */
export function manifestPruefen(daten: unknown): ManifestErgebnis {
  const geparst = MANIFEST_SCHEMA.safeParse(daten);
  if (!geparst.success) {
    return { ok: false, grund: `Modul-Manifest ungültig: ${fehlerBeschreiben(geparst.error)}` };
  }
  return { ok: true, manifest: geparst.data };
}

/** Wie `manifestPruefen`, aber ab rohem YAML-Text. */
export function manifestAusText(text: string): ManifestErgebnis {
  let daten: unknown;
  try {
    daten = yamlParsen(text);
  } catch (fehler) {
    return { ok: false, grund: `Kein gültiges YAML: ${fehler instanceof Error ? fehler.message : 'unbekannt'}` };
  }
  return manifestPruefen(daten);
}

/** Der Grund, warum der Kern dieser Version das Modul nicht tragen kann; Vorabversionen zählen mit. */
export function kernFehler(manifest: Pick<ModulManifest, 'kennung' | 'kern'>, version: string): string | undefined {
  return semverErfuellt(version, manifest.kern, { includePrerelease: true })
    ? undefined
    : `Das Modul ${manifest.kennung} braucht Cockpit ${manifest.kern}, installiert ist ${version}.`;
}

/** true, wenn das oberste Objekt `manifest: 1` trägt – unterscheidet Manifest von Block. */
export function istManifestDokument(daten: unknown): boolean {
  return daten !== null && typeof daten === 'object' && !Array.isArray(daten) && (daten as Record<string, unknown>).manifest === MANIFEST_FORMAT;
}
