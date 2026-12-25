/**
 * Der Aufseher (COPI-261) als echter Prozess mit kleinen Kindprogrammen und verkürzten Zeiten. Was ein Kind tut, steht je Nummer des
 * Stands in `verhalten.json`; jeder Start schreibt eine Zeile auf die gemeinsame Ausgabe.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it, type TestContext } from 'vitest';
import { standSchreiben } from '../src/module/code/verzeichnis.js';
import { codeOrdnerEntfernen, leererOrdner } from './modul-code-hilfen.js';

const ZEITEN = { taktMs: 25, stilleMs: 5_000, bereitMs: 10_000, fristMs: 300, pauseMs: 20 };

/** Für Tests, in denen ein Kind hängt; überall sonst hat ein ausgelasteter Rechner länger Zeit. Auf die Frist nach SIGTERM darf dann nichts warten. */
const HAENGT = { stilleMs: 1_000, fristMs: 60_000 };

const KIND = `import { readFileSync, writeFileSync } from 'node:fs';
const datei = (name) => new URL(name, import.meta.url);
const nummerLesen = () => { try { return JSON.parse(readFileSync(datei('stand.json'), 'utf8')).nummer; } catch { return ''; } };
const senden = (nachricht) => new Promise((fertig) => process.send(nachricht, fertig));
const aus = process.env.COCKPIT_CODE_AUS === 'ja';
const verhalten = JSON.parse(readFileSync(datei('verhalten.json'), 'utf8'));
const art = aus ? verhalten.aus : (verhalten[nummerLesen()] ?? 'gut');
console.log(JSON.stringify({ start: process.pid, aus, aufseher: process.env.COCKPIT_AUFSEHER, schluessel: 'COCKPIT_LIZENZSCHLUESSEL' in process.env }));
process.on('disconnect', () => process.exit(1));
// Wie das Cockpit nach dem Laden: In einer Endlosschleife läuft der Empfänger nie, und SIGTERM bleibt ohne Wirkung.
if (art === 'stur' || art === 'haenger') process.on('SIGTERM', () => console.log('SIGTERM gehört'));
if (art === 'schema') process.exit(3);
if (art === 'fehlstart') process.exit(7);
if (art === 'wechsel') writeFileSync(datei('stand.json'), JSON.stringify({ nummer: verhalten.naechster, module: [] }));
if (art === 'defekt') writeFileSync(datei('stand.json'), '{"nummer":');
await senden({ art: 'stand', nummer: nummerLesen() });
// Auch Modulcode kann senden; der Aufseher muss das aushalten.
await senden(null);
if (!aus) await senden({ art: 'laden' });
if (art === 'erst-absturz') {
  writeFileSync(datei('verhalten.json'), JSON.stringify({ ...verhalten, [nummerLesen()]: 'wechsel', nachWechsel: 'absturz' }));
  process.exit(1);
}
if (art === 'falscher-stand') await senden({ art: 'stand', nummer: verhalten.naechster });
if (art === 'exit-3') process.exit(3);
if (art === 'schleife') for (;;);
if (art === 'langsam') {
  for (let modul = 0; modul < 5; modul += 1) {
    await new Promise((weiter) => setTimeout(weiter, 1_200));
    await senden({ art: 'laden' });
  }
}
setInterval(() => process.send({ art: 'lebt' }), 50);
if (art !== 'stumm') {
  await senden({ art: 'bereit' });
  console.log(JSON.stringify({ bereit: process.pid }));
  if (art === 'absturz' || art === 'defekt' || verhalten.nachWechsel === 'absturz' && !aus) process.exit(1);
  if (art === 'haenger') for (;;);
}
`;

interface Zeile {
  readonly start?: number;
  readonly bereit?: number;
  readonly aus?: boolean;
  readonly aufseher?: string;
  readonly schluessel?: boolean;
  readonly msg?: string;
}

function lebt(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function umschalten(ordner: string): Promise<string> {
  const nummer = randomUUID();
  await standSchreiben(ordner, { nummer, module: [] });
  return nummer;
}

/** Startet den Aufseher und räumt nach dem Test auf (über dessen Kontext, denn die Tests laufen gleichzeitig); `verhalten` gilt für den ersten Stand, `aus` für ein Kind mit abgeschaltetem Code, `weitere` für andere Nummern. */
async function starten({ onTestFinished }: TestContext, verhalten: string, { aus = 'gut', weitere = {}, umgebung = {}, zeiten = {} }: { aus?: string; weitere?: Record<string, string>; umgebung?: Record<string, string>; zeiten?: Partial<typeof ZEITEN> } = {}) {
  const ordner = leererOrdner();
  const nummer = await umschalten(ordner);
  writeFileSync(path.join(ordner, 'verhalten.json'), JSON.stringify({ [nummer]: verhalten, aus, ...weitere }));
  writeFileSync(path.join(ordner, 'kind.mjs'), KIND);
  const aufseher = path.join(ordner, 'aufseher.mjs');
  writeFileSync(
    aufseher,
    `import { aufseherStarten } from ${JSON.stringify(pathToFileURL(path.resolve('src/server/aufseher.ts')).href)};
aufseherStarten(${JSON.stringify(path.join(ordner, 'kind.mjs'))}, ${JSON.stringify({ ordner, zeiten: { ...ZEITEN, ...zeiten } })});`,
  );
  const prozess = spawn(process.execPath, ['--import', 'tsx', aufseher], { env: { PATH: process.env.PATH ?? '', ...umgebung }, stdio: ['ignore', 'pipe', 'pipe'] });
  let ausgabe = '';
  prozess.stdout.on('data', (stueck: Buffer) => (ausgabe += stueck.toString()));
  prozess.stderr.on('data', (stueck: Buffer) => (ausgabe += stueck.toString()));
  const zeilen = (): Zeile[] => ausgabe.split('\n').filter((zeile) => zeile.startsWith('{')).map((zeile) => JSON.parse(zeile) as Zeile);
  const starts = (): Zeile[] => zeilen().filter((zeile) => zeile.start !== undefined);
  const bereite = (): Zeile[] => zeilen().filter((zeile) => zeile.bereit !== undefined);
  const ende = once(prozess, 'exit').then(([code]) => code as number | null);
  onTestFinished(() => {
    prozess.kill('SIGKILL');
    starts().map((zeile) => zeile.start ?? 0).filter(lebt).forEach((pid) => process.kill(pid, 'SIGKILL'));
  });
  const warten = async (bedingung: () => boolean): Promise<void> => {
    const spaetestens = performance.now() + 10_000;
    while (!bedingung()) {
      if (performance.now() > spaetestens) {
        throw new Error(`Nicht eingetreten. Ausgabe:
${ausgabe}`);
      }
      await pause(20);
    }
  };
  return { ordner, prozess, starts, bereite, ende, warten, ausgabe: () => ausgabe };
}

afterAll(codeOrdnerEntfernen);

describe.concurrent('Aufseher', () => {
  it('startet das Kind mit seiner Kennzeichnung und bei neuem Stand neu, ohne einen Absturz zu zählen', async (test) => {
    const lauf = await starten(test, 'gut');
    await lauf.warten(() => lauf.bereite().length === 1);
    for (let anzahl = 2; anzahl <= 5; anzahl += 1) {
      await umschalten(lauf.ordner);
      await lauf.warten(() => lauf.bereite().length === anzahl);
    }

    expect(lauf.starts().every((zeile) => zeile.aus === false && zeile.aufseher === 'ja')).toBe(true);
    expect(lauf.starts().slice(0, -1).some((zeile) => lebt(zeile.start ?? 0))).toBe(false);
  });

  it('gibt den Lizenzschlüssel nicht an das Kind weiter und warnt einmal, ohne den Wert', async (test) => {
    const lauf = await starten(test, 'gut', { umgebung: { COCKPIT_LIZENZSCHLUESSEL: 'kunde:probewert-nur-hier' } });
    await lauf.warten(() => lauf.bereite().length === 1);

    expect(lauf.starts().map((zeile) => zeile.schluessel)).toEqual([false]);
    expect(lauf.ausgabe().match(/COCKPIT_LIZENZSCHLUESSEL gehört nur zum Installer/g)).toHaveLength(1);
    expect(lauf.ausgabe()).not.toContain('probewert');
  });

  it('lässt ein gesundes Kind in Ruhe, auch wenn stand.json kurz unlesbar ist', async (test) => {
    const lauf = await starten(test, 'gut');
    await lauf.warten(() => lauf.bereite().length === 1);
    writeFileSync(path.join(lauf.ordner, 'stand.json'), '{"nummer":');
    await pause(600);

    expect(lauf.starts()).toHaveLength(1);
    expect(lauf.ausgabe().match(/stand\.json ist nicht lesbar/g)).toHaveLength(1);
  });

  it('beendet eine Endlosschleife beim Laden und ist nach dem nächsten Standwechsel wieder bereit', async (test) => {
    const lauf = await starten(test, 'schleife', { zeiten: HAENGT });
    await lauf.warten(() => lauf.starts().length === 2);
    expect(lauf.bereite()).toEqual([]);
    await umschalten(lauf.ordner);
    await lauf.warten(() => lauf.bereite().length === 1);

    expect(lauf.starts().at(-1)?.aus).toBe(false);
    expect(lebt(lauf.starts()[0]?.start ?? 0)).toBe(false);
  });

  it('beendet ein Kind bei neuem Stand geordnet, nicht sofort', async (test) => {
    const lauf = await starten(test, 'stur');
    await lauf.warten(() => lauf.bereite().length === 1);
    await umschalten(lauf.ordner);
    await lauf.warten(() => lauf.bereite().length === 2);

    expect(lauf.ausgabe()).toContain('SIGTERM gehört');
  });

  it('beendet ein Kind, das sich meldet, aber nie bereit wird', async (test) => {
    const lauf = await starten(test, 'stumm', { zeiten: { bereitMs: 1_000 } });
    await lauf.warten(() => lauf.starts().length === 2);

    expect(lauf.ausgabe()).toContain('nicht rechtzeitig bereit');
  });

  it('beendet einen Hänger im Betrieb sofort und startet neu', async (test) => {
    const lauf = await starten(test, 'haenger', { zeiten: HAENGT });
    await lauf.warten(() => lauf.starts().length === 2);

    expect(lebt(lauf.starts()[0]?.start ?? 0)).toBe(false);
    expect(lauf.ausgabe()).toContain('antwortet nicht mehr');
  });

  it('startet nach dem dritten Absturz ohne Modulcode, bis sich der Stand ändert', async (test) => {
    const lauf = await starten(test, 'absturz');
    await lauf.warten(() => lauf.bereite().length === 4);
    await pause(600);

    expect(lauf.starts().map((zeile) => [zeile.aus, zeile.aufseher])).toEqual([...Array<unknown>(3).fill([false, 'ja']), [true, 'ohne-code']]);
    await umschalten(lauf.ordner);
    await lauf.warten(() => lauf.bereite().length === 5);
    expect(lauf.starts().at(-1)).toMatchObject({ aus: false, aufseher: 'ja' });
  });

  it('endet mit dem Code des Kindes, wenn es auch ohne Modulcode nicht startet', async (test) => {
    const lauf = await starten(test, 'absturz', { aus: 'fehlstart' });

    expect(await lauf.ende).toBe(7);
    expect(lauf.starts()).toHaveLength(4);
  });

  it('endet sofort, wenn der Code von Hand abgeschaltet ist und das Kind nicht startet', async (test) => {
    const lauf = await starten(test, 'gut', { aus: 'fehlstart', umgebung: { COCKPIT_CODE_AUS: 'ja' } });

    expect(await lauf.ende).toBe(7);
    expect(lauf.starts()).toEqual([expect.objectContaining({ aus: true, aufseher: 'ja' })]);
  });

  it('endet mit 3, wenn das Schema nicht passt', async (test) => {
    const lauf = await starten(test, 'schema');

    expect(await lauf.ende).toBe(3);
    expect(lauf.starts()).toHaveLength(1);
  });

  it('zählt ein Ende vor dem Laden von Modulcode nie als Absturz und endet mit dem Code des Kindes', async (test) => {
    const lauf = await starten(test, 'fehlstart');

    expect(await lauf.ende).toBe(7);
    expect(lauf.starts()).toHaveLength(1);
    expect(lauf.ausgabe()).not.toContain('abgestürzt');
  });

  it('zählt Exit 3 nach dem Beginn des Ladens als Absturz', async (test) => {
    const lauf = await starten(test, 'exit-3');
    await lauf.warten(() => lauf.bereite().length === 1);

    expect(lauf.starts().map((zeile) => zeile.aus)).toEqual([false, false, false, true]);
  });

  it('gibt jedem Modul die Zeit bis zur Bereitschaft neu', async (test) => {
    // Zusammen laden die Module 6 Sekunden. Die Frist gilt auch für den Start von Node, der auf einem ausgelasteten Rechner dauert.
    const lauf = await starten(test, 'langsam', { zeiten: { bereitMs: 5_000 } });
    await lauf.warten(() => lauf.bereite().length === 1);

    expect(lauf.starts()).toHaveLength(1);
  });

  it('übernimmt die Nummer, die das Kind geladen hat, auch wenn er selbst noch die alte gelesen hatte', async (test) => {
    const lauf = await starten(test, 'wechsel', { weitere: { naechster: randomUUID() } });
    await lauf.warten(() => lauf.bereite().length === 1);
    await pause(600);

    expect(lauf.starts()).toHaveLength(1);
  });

  it('glaubt keine Nummer mehr, sobald Modulcode läuft', async (test) => {
    const lauf = await starten(test, 'falscher-stand', { weitere: { naechster: randomUUID() } });
    await lauf.warten(() => lauf.bereite().length === 1);
    await pause(600);

    expect(lauf.starts()).toHaveLength(1);
    expect(lauf.ausgabe()).not.toContain('neuer Stand');
  });

  it('beginnt mit einer Nummer, die erst das Kind meldet, neu zu zählen', async (test) => {
    const lauf = await starten(test, 'erst-absturz', { weitere: { naechster: randomUUID() } });
    await lauf.warten(() => lauf.starts().some((zeile) => zeile.aus === true));

    // Einmal mit dem alten Stand, dann dreimal mit dem neuen.
    expect(lauf.starts().map((zeile) => zeile.aus)).toEqual([false, false, false, false, true]);
  });

  it('lädt den Code wieder, wenn erst das Kind ohne Modulcode den neuen Stand sieht', async (test) => {
    const lauf = await starten(test, 'absturz', { aus: 'wechsel', weitere: { naechster: randomUUID() } });
    await lauf.warten(() => lauf.starts().length === 5);

    expect(lauf.starts().map((zeile) => zeile.aus)).toEqual([false, false, false, true, false]);
  });

  it('zählt weiter, wenn stand.json bei einem Neustart unlesbar ist', async (test) => {
    const lauf = await starten(test, 'defekt', { weitere: { '': 'absturz' } });
    await lauf.warten(() => lauf.starts().some((zeile) => zeile.aus === true));

    expect(lauf.starts().map((zeile) => zeile.aus)).toEqual([false, false, false, true]);
  });

  it.for(['SIGTERM', 'SIGINT'] as const)('beendet bei %s beide und startet nichts mehr', async (signal, test) => {
    const lauf = await starten(test, 'gut');
    await lauf.warten(() => lauf.bereite().length === 1);
    lauf.prozess.kill(signal);

    expect(await lauf.ende).toBe(0);
    expect(lauf.starts()).toHaveLength(1);
    expect(lebt(lauf.starts()[0]?.start ?? 0)).toBe(false);
  });

  it('beendet nach der Frist auch ein Kind, das SIGTERM überhört', async (test) => {
    const lauf = await starten(test, 'stur');
    await lauf.warten(() => lauf.bereite().length === 1);
    lauf.prozess.kill('SIGTERM');

    expect(await lauf.ende).toBe(0);
    expect(lauf.ausgabe()).toContain('SIGTERM gehört');
    expect(lebt(lauf.starts()[0]?.start ?? 0)).toBe(false);
  });
});
