/**
 * Wächter für die Sprache des Handbuchs (COPI-262): interne Kürzel und Entwickler-Interna bleiben draußen.
 *
 * `NOCH_ZU_UEBERARBEITEN` nennt die Seiten, die heute noch verstoßen. Die Liste darf nur schrumpfen: eine Seite
 * darauf, die nicht mehr verstößt oder nicht existiert, lässt den Test ebenfalls scheitern.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { handbuchVerstoesse, TEILE, type Teil } from '../scripts/handbuch/regeln.js';

const WURZEL = 'docs/handbuch';

const NOCH_ZU_UEBERARBEITEN: readonly string[] = [
  'benutzer/README.md',
  'benutzer/agenten-detail.md',
  'benutzer/anmelden.md',
  'benutzer/app.md',
  'benutzer/benachrichtigungen.md',
  'benutzer/chat.md',
  'benutzer/dashboard.md',
  'benutzer/freigaben.md',
  'benutzer/mein-konto.md',
  'benutzer/meldungen.md',
  'admin/benutzer.md',
  'admin/betreuer-zugriff.md',
  'admin/einladungen.md',
  'admin/module.md',
  'admin/nie-loeschen.md',
  'admin/protokoll.md',
  'admin/rollen.md',
  'admin/updates.md',
  'admin/vertretung.md',
  'admin/verwaltung.md',
  'betreuer/README.md',
  'betreuer/agenten.md',
  'betreuer/befehle.md',
  'betreuer/ersteinrichtung.md',
  'betreuer/erststart.md',
  'betreuer/geheimnisse.md',
  'betreuer/konfiguration.md',
  'betreuer/pipeline.md',
  'betreuer/release.md',
  'betreuer/routen.md',
  'betreuer/schema-migrationen.md',
  'betreuer/sicherheit.md',
  'entwickler/README.md',
  'entwickler/agenten-api.md',
  'entwickler/entwicklung.md',
  'entwickler/ereignisse.md',
  'entwickler/oberflaeche.md',
  'entwickler/status.md',
  'entwickler/struktur.md',
];

/** Alle Seiten eines Teils, auch in Unterordnern, als Pfad unter `docs/handbuch`. */
function seiten(teil: Teil): string[] {
  return readdirSync(`${WURZEL}/${teil}`, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.md'))
    .map((name) => `${teil}/${name}`)
    .sort();
}

function verstoesseDerSeite(teil: Teil, seite: string): string[] {
  return handbuchVerstoesse(teil, readFileSync(`${WURZEL}/${seite}`, 'utf8'));
}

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
    'Tests: siehe Repo.',
    'Ein Test stellt das sicher.',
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
  ])('lässt normale Sätze durch: %s', (text) => {
    expect(handbuchVerstoesse('benutzer', text)).toEqual([]);
  });

  it('erlaubt Entwicklern und Betreuern Pfade und Tabellennamen, aber keine Ticketnummern', () => {
    for (const teil of ['entwickler', 'betreuer'] as const) {
      expect(handbuchVerstoesse(teil, '`src/auth/tor.ts` liest `cockpit.nutzer` und antwortet `404` auf `GET /x`.')).toEqual([]);
      expect(handbuchVerstoesse(teil, 'Seit COPI-45.')).toHaveLength(1);
    }
  });

  it('nennt Zeile und Fundstelle', () => {
    expect(handbuchVerstoesse('admin', 'Erste Zeile.\nSeit COPI-45 in `src/a.ts`.')).toEqual(['Zeile 2: Ticketnummer „COPI-45“', 'Zeile 2: Quelltext-Pfad „src/a.ts“']);
  });
});

describe('Handbuch-Sprache: Seiten', () => {
  it('führt auf der Liste nur vorhandene Seiten', () => {
    expect(NOCH_ZU_UEBERARBEITEN.filter((seite) => !existsSync(`${WURZEL}/${seite}`))).toEqual([]);
  });

  describe.each(TEILE)('%s', (teil) => {
    it.each(seiten(teil))('%s', (seite) => {
      const verstoesse = verstoesseDerSeite(teil, seite);
      if (NOCH_ZU_UEBERARBEITEN.includes(seite)) {
        expect(verstoesse, `${seite} verstößt nicht mehr: aus NOCH_ZU_UEBERARBEITEN streichen`).not.toEqual([]);
      } else {
        expect(verstoesse, `${WURZEL}/${seite}`).toEqual([]);
      }
    });
  });
});
