# Handbuch

Der Einstieg in die Dokumentation des Cockpits, gegliedert nach Zielgruppen. Kapitel ohne Inhalt tragen nur die
Überschrift und „Folgt mit Cockpit 2.0“. Die Seite [`docs/handbuch.md`](../handbuch.md) verweist auf dieselben Kapitel.

## Für wen welcher Teil ist

| Teil | Für wen | Kapitel |
| --- | --- | --- |
| [Benutzer](benutzer/README.md) | Mitarbeiter und Betriebs-Admins im Alltag | Anmelden, Navigation, Dashboard, Posteingang und Meldungen, Freigaben, Chat, Agenten, Mein Konto, Handy |
| [Administratoren](admin/README.md) | Betriebs-Admin einer Instanz | Überblick, Einladen, Benutzer, Rollen, Zugriff des Betreuers, Module, Updates, Kanäle, Logo, Navigation, Dashboards |
| [Betreuer](betreuer/README.md) | wer eine Instanz aufsetzt und betreut | Installation, Ersteinrichtung, Updates, KI-System anbinden, Agenten anbinden, Installer, Wiederherstellung |
| [Entwickler](entwickler/README.md) | wer Module baut oder den Kern erweitert | Modul-Manifest, Modul bauen, Code-Module, Agenten-API, Kern als Paket |

## Weitere Dokumente

- [Installation](../installation.md): eine Instanz aufsetzen, aktualisieren, zurückrollen
- [Modul-Manifest](../modul-manifest.md) und [Modul-Vertrag](../modul-vertrag.md): wie ein Modul sich beschreibt
- [Agenten-API](../agenten-api.md) und [Koordinator-API](../koordinator-api.md)
- [Der Kern als Abhängigkeit](../erweiterungen.md)
- [Architektur-Leitplanken](../architektur-leitplanken.md) und [ADRs](../adr/README.md)

Bilder für das Handbuch liegen in [`bilder/`](bilder/).

## Bilder erneuern

Die Bilder entstehen aus der Demo-Instanz, nicht von Hand: Auf ihnen stehen nur Demodaten (Kennungen mit `demo-`, Adressen unter `.invalid`), keine echten Namen und keine Kundendaten. Die Aufnahmen und ihre Dateinamen (`<bereich>-<seite>-<zustand>.png`) stehen in `AUFNAHMEN` in `scripts/handbuch-bilder.ts`.

1. Eine lokale Datenbank bereitstellen und `DATABASE_URL` darauf setzen (Host `localhost`; das Werkzeug bricht bei allem anderen und unter `CI` ab). Nie die Testdatenbank (`_test`) und nie eine Instanz mit echten Daten nehmen.
2. Die Demodaten einspielen: `VORSCHAU_JETZT=2026-12-01T09:00:00Z ./dev demo` (oder `npx tsx scripts/dev/demo-daten.ts`); mit derselben festen Zeit wie in Schritt 4, sonst liegen die Zeiten der Demodaten und die Uhr der Vorschau auseinander. Das räumt vorher nur die eigenen Demodaten ab. Für gleiche Zähler im Kopf vor jedem Lauf eine frische Datenbank nehmen.
3. Einmalig Playwright mit einem Chromium versorgen: `npx playwright install chromium`. Ist schon eine Chromium-Headless-Shell in `~/Library/Caches/ms-playwright` installiert, nimmt das Skript sie nur, wenn Sie ihren Pfad in `HANDBUCH_BROWSER_PFAD` nennen (zum Beispiel `~/Library/Caches/ms-playwright/chromium_headless_shell-<revision>/chrome-headless-shell-mac-arm64/chrome-headless-shell`); ohne die Variable startet Playwrights eigenes Chromium.
4. `VORSCHAU_JETZT=2026-12-01T09:00:00Z npm run handbuch-bilder`. Die feste Zeit (ISO-Zeitpunkt mit Zeitzone) hält die Uhr der Vorschauen an, damit „vor 3 Min.“ und „Stand: heute, 14:00“ bei jedem Lauf gleich bleiben und nicht als Bildrauschen im Diff erscheinen. Die Bilder von Chat, Antwortentwurf und Auswahl zeigen Zeiten aus der Datenbank; für sie Demodaten und Aufnahme ohne `VORSCHAU_JETZT` laufen lassen. Das Skript startet je Rolle eine Vorschau (`scripts/dev/vorschau.ts`, Ports ab 3100), für die Anmeldeseite das Cockpit selbst, und eigene Prozesse für den Chat, „Mein Konto“, Kanäle und Betriebs-Admins (`ausstattung` in `AUFNAHMEN`). Keiner davon bekommt Zugangsdaten aus der eigenen Umgebung (`SMTP_*`, `REPOWACHE_*`, `COCKPIT_*` außer `COCKPIT_VERSION`). Es gibt den Konten der Vorschau erfundene Namen, nennt den Betrieb „Musterbetrieb“, legt ein erfundenes Gespräch, einen Passkey, den Kanal „Team-Postfach“ und das eigene Dashboard „Mein Überblick“ an, nimmt alle Bilder auf (Desktop 1440 × 900, lange Seiten 1440 × 1424, mobil 390 × 844) und beendet die Vorschauen wieder. Die Darstellung der Vorschau-Konten setzt es danach auf „Wie System“ zurück.
5. Die Bilder ansehen (Schublade offen, Glocke offen, Konto dunkel) und mit den geänderten Handbuchseiten committen. Eine neue Aufnahme braucht einen Eintrag in `AUFNAHMEN` und einen Link in der passenden Seite.

Die Bilder sind auf die Fenstergröße zugeschnitten und bleiben meist unter 200 KB. Ein Lauf gehört nie in die CI und nicht in `npm test`.
