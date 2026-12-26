/**
 * Wächter für die Sprache des Handbuchs (COPI-262): interne Kürzel und Entwickler-Interna bleiben draußen.
 * Betreuer und Entwickler dürfen Technik nennen, für sie gilt nur die Kürzelregel. Sie gilt auch für die Dokumente neben dem
 * Handbuch, auf die es verweist.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NUTZUNG } from '../src/cli/befehle.js';
import { handbuchVerstoesse, TEILE, type Teil } from '../scripts/handbuch/regeln.js';

const WURZEL = 'docs/handbuch';

/** Dokumente außerhalb des Handbuchs, die Betreuer und Entwickler lesen. */
const DOKUMENTE = ['installation', 'modul-manifest', 'modul-vertrag', 'modul-code', 'agenten-api', 'koordinator-api', 'erweiterungen', 'pipeline-api'].map(
  (name) => `docs/${name}.md`,
);

/** Alle Seiten eines Teils, auch in Unterordnern, als Pfad ab der Wurzel des Repos. */
function seiten(teil: Teil): string[] {
  return readdirSync(`${WURZEL}/${teil}`, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.md'))
    .map((name) => `${WURZEL}/${teil}/${name}`)
    .sort();
}

/** Geprüfte Seiten mit ihrem Regelsatz; Übersicht und Dokumente gelten wie die Entwickler: nur Kürzel. */
const GEPRUEFT: readonly { seite: string; teil: Teil }[] = [
  { seite: `${WURZEL}/README.md`, teil: 'entwickler' },
  ...DOKUMENTE.map((seite) => ({ seite, teil: 'entwickler' as const })),
  ...TEILE.flatMap((teil) => seiten(teil).map((seite) => ({ seite, teil }))),
];

describe('Handbuch-Sprache: Regeln', () => {
  it.each(['(COPI-45)', 'Epic E2', 'src/auth/tor.ts', 'cockpit.nutzer', 'Folgt mit Cockpit 2.0'])('meldet bei Benutzern genau einen Verstoß: %s', (text) => {
    expect(handbuchVerstoesse('benutzer', text)).toHaveLength(1);
  });

  it.each([
    'JAC-577',
    'siehe Punkt 85',
    'liegt in `test/hilfen.ts`',
    '../../scripts/dev/demo.ts',
    'Migration `0011_tor.sql`',
    'die Vorlage uebersicht.njk',
    'die Tabelle `cockpit."user"`',
    'die Spalte cockpit.nachricht.zugestellt_am',
    'antwortet mit `403`',
    'dieselbe neutrale 404-Seite',
    'endet mit 403 und einem Hinweis',
    'Abos (404/410) werden abgemeldet',
    'die neutrale **404**',
    'ergibt HTTP 500',
    'zurück zu `POST /chat`',
    '**`GET\n/module/:kennung`**',
    'Getestet in der Suite.',
    'die Spalte `email`',
    'in der Tabelle `nutzer`',
    'merkt sich `email_aenderung`',
    'setzt `geloescht_am`',
    'ruft `nie_loeschen()` auf',
    'die Seite /module/:kennung zeigt',
    '`/benutzer/:id/…`',
    'der Link `/einladung/<token>`',
    'unter `/api/auth/…`',
    'fragt /intern/zustand ab',
    'Die Testsuite deckt das ab.',
    'Jeder Testfall ist grün.',
    'Ein Integrationstest prüft das.',
    'Ein Unit-Test prüft das.',
    'Ein automatischer Test prüft das.',
    'Geprüft mit Vitest.',
    'Starten Sie `npm test`.',
    'Fehler 404',
    'Die Antwort 409 kommt.',
    'Die Anfrage wird mit 404 abgewiesen.',
    'Das Cockpit antwortet mit 422.',
    'Er sieht die 404-Seite.',
    'Das folgt mit Cockpit 2.0.',
    'Seit COPI\u201145.',
  ])('meldet bei Administratoren: %s', (text) => {
    expect(handbuchVerstoesse('admin', text)).not.toEqual([]);
  });

  it.each([
    'Wählen Sie **Fertig**.',
    'Ein Text mit bis zu 500 Zeichen.',
    'Höchstens 200 Zeilen, danach 300 Anfragen, gültig seit 2026.',
    'Öffnen Sie `https://cockpit.example.com/anmelden`.',
    'Die Adresse lautet cockpit.example.com und läuft auf Port 443.',
    'Die Datei heißt `eingang.cockpit.yaml` und beschreibt das Modul.',
    '**Testmail an mich senden** schickt einen Test-Push.',
    '## Testen',
    'Gelingt es nicht, steht dort `slack-404`.',
    'Das Cockpit läuft mit Node.js.',
    'Ein Punkt in der Navigation.',
    'Siehe [Modul-Vertrag](../../modul-vertrag.md).',
    'Setzen Sie `COCKPIT_CHAT_TAGESLIMIT`.',
    'Öffnen Sie `/anmelden`.',
    'Eine Tabelle zeigt die Werte.',
    'Ein Test genügt.',
    'Der Test war erfolgreich.',
    'Tests laufen dort nicht.',
    'Es sind 302 offene Meldungen.',
    'Raum 401',
    'Platz für über 410 Gäste',
    'Es bleiben **422** Aufgaben.',
    'Sie sehen bis\u00a0zu 403 Einträge.',
    'Die Liste endet mit 200 Einträgen.',
    'Die Datei cockpit.log und `cockpit.env` liegen daneben.',
    'Der Dienst cockpit.service und das Archiv cockpit.tar.gz.',
    'Die Adresse ist cockpit.example.app.',
    'Danach folgt mit etwas Abstand die Liste.',
  ])('lässt normale Sätze durch: %s', (text) => {
    expect(handbuchVerstoesse('benutzer', text)).toEqual([]);
  });

  it('erlaubt Entwicklern und Betreuern Pfade und Tabellennamen, aber keine Ticketnummern', () => {
    for (const teil of ['entwickler', 'betreuer'] as const) {
      expect(handbuchVerstoesse(teil, '`src/auth/tor.ts` liest `cockpit.nutzer` und antwortet `404` auf `GET /x`.')).toEqual([]);
      expect(handbuchVerstoesse(teil, 'Seit COPI-45.')).toHaveLength(1);
    }
  });

  it.each([
    'Offen (E7): Aufbewahrung.',
    'So steht es in E12.',
    'fragt nie selbst (ADR 4)',
    'laut ADR 13.1 und',
    'empfohlen (ADR Abschnitt 7)',
    'ADR\n0002 gilt hier.',
    'ADR 4, siehe [Chat](chat.md)',
    'laut Architektur-Vorschlag',
    'nach Stefans Freigabe',
    'Entscheidung Stefan, 13.10.2026',
    '"von": "Stefan Jacomeit"',
    'Empfehlung Alex:',
    'Tims Intake',
  ])('meldet in allen Teilen genau einen Verstoß: %s', (text) => {
    for (const teil of TEILE) {
      expect(handbuchVerstoesse(teil, text)).toHaveLength(1);
    }
  });

  it.each([
    'siehe [ADR 0002](../../adr/0002-freigabe-direkt.md)',
    'siehe [die Begründung in ADR 0001, Digest](../../adr/0001-digest-aus-der-umgebung.md)',
    'Alle [ADRs](../adr/README.md) im Überblick',
    'der E2E-Test und `e2-abnahme`',
    'Farbe `#E5`, Code E404, AE5 und `X-E1`',
    'das Paket `github:Stefan39/cockpit#v1.2.0` und `@stefan39/cockpit`',
    'das Secret `JACOMEIT_DEV_CLIENT_ID` der App `jacomeit-dev`',
    'Alexandra und das Timing',
  ])('lässt Links auf ADRs, Repo-Namen und ähnliche Wörter durch: %s', (text) => {
    expect(handbuchVerstoesse('entwickler', text)).toEqual([]);
  });

  it('nennt Zeile und Fundstelle', () => {
    expect(handbuchVerstoesse('admin', 'Erste Zeile.\nSeit COPI-45 in `src/a.ts`.')).toEqual(['Zeile 2: Ticketnummer „COPI-45“', 'Zeile 2: Quelltext-Pfad „src/a.ts“']);
  });
});

describe('Handbuch-Sprache: Seiten', () => {
  it.each(GEPRUEFT)('$seite', ({ seite, teil }) => {
    expect(handbuchVerstoesse(teil, readFileSync(seite, 'utf8'))).toEqual([]);
  });
});

describe('Hilfe des Server-Kommandos', () => {
  it('nennt keine Personen', () => {
    expect(handbuchVerstoesse('entwickler', NUTZUNG).filter((verstoss) => verstoss.includes('Personenname'))).toEqual([]);
  });
});
