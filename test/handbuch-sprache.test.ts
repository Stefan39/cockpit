/**
 * Wächter für die Sprache des Handbuchs (COPI-262): interne Kürzel und Entwickler-Interna bleiben draußen.
 *
 * `NOCH_ZU_UEBERARBEITEN` nennt die Seiten, die heute noch verstoßen. Ein Eintrag, der nicht mehr verstößt, nicht
 * existiert oder außerhalb des Prüfbereichs liegt (`README.md` und die vier Teile), lässt den Test scheitern.
 * Neue Einträge verhindert der Test nicht; das prüft das Review.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { handbuchVerstoesse, TEILE, type Teil } from '../scripts/handbuch/regeln.js';

const WURZEL = 'docs/handbuch';

const NOCH_ZU_UEBERARBEITEN: readonly string[] = [
  'README.md',
  'benutzer/README.md',
  'benutzer/agenten-detail.md',
  'benutzer/app.md',
  'benutzer/benachrichtigungen.md',
  'benutzer/chat.md',
  'benutzer/dashboard.md',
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

/** Geprüfte Seiten mit ihrem Regelsatz; die Übersicht `README.md` gilt wie die Entwickler: nur Kürzel. */
const GEPRUEFT: readonly { seite: string; teil: Teil }[] = [
  { seite: 'README.md', teil: 'entwickler' },
  ...TEILE.flatMap((teil) => seiten(teil).map((seite) => ({ seite, teil }))),
];

/** Einträge der Liste, die kein Test ansieht. */
function ausserhalb(liste: readonly string[]): string[] {
  return liste.filter((eintrag) => !GEPRUEFT.some(({ seite }) => seite === eintrag));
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

  it('nennt Zeile und Fundstelle', () => {
    expect(handbuchVerstoesse('admin', 'Erste Zeile.\nSeit COPI-45 in `src/a.ts`.')).toEqual(['Zeile 2: Ticketnummer „COPI-45“', 'Zeile 2: Quelltext-Pfad „src/a.ts“']);
  });
});

describe('Handbuch-Sprache: Seiten', () => {
  it('erkennt Einträge außerhalb des Prüfbereichs', () => {
    const fremd = ['bilder/dashboard-admin-desktop.png', '../installation.md', 'benutzer/fehlt.md'];
    expect(ausserhalb([...fremd, 'README.md'])).toEqual(fremd);
  });

  it('führt auf der Liste nur geprüfte Seiten', () => {
    expect(ausserhalb(NOCH_ZU_UEBERARBEITEN)).toEqual([]);
  });

  it.each(GEPRUEFT)('$seite', ({ seite, teil }) => {
    const verstoesse = handbuchVerstoesse(teil, readFileSync(`${WURZEL}/${seite}`, 'utf8'));
    if (NOCH_ZU_UEBERARBEITEN.includes(seite)) {
      expect(verstoesse, `${seite} verstößt nicht mehr: aus NOCH_ZU_UEBERARBEITEN streichen`).not.toEqual([]);
    } else {
      expect(verstoesse, `${WURZEL}/${seite}`).toEqual([]);
    }
  });
});
