# Handbuch

Der Einstieg in die Dokumentation des Cockpits, gegliedert nach Zielgruppen. Jeder Teil steht für sich: Lesen Sie den, der
zu Ihrer Aufgabe passt. Die Seite [`docs/handbuch.md`](../handbuch.md) verweist auf dieselben Kapitel.

## Für wen welcher Teil ist

| Teil | Für wen | Kapitel |
| --- | --- | --- |
| [Benutzer](benutzer/README.md) | Mitarbeiter und Betriebs-Admins im Alltag | Anmelden, Navigation, Dashboard, Posteingang und Meldungen, Freigaben, Chat, Agenten, Mein Konto, Handy |
| [Administratoren](admin/README.md) | Betriebs-Admin einer Instanz | Überblick, Einladen, Benutzer, Rollen, Zugriff des Betreuers, Module, Updates, Kanäle, Logo, Navigation, Dashboards |
| [Betreuer](betreuer/README.md) | wer eine Instanz aufsetzt und betreut | Installation, Ersteinrichtung mit Installer, KI-System und Agenten anbinden, Betrieb und Updates, Wiederherstellung |
| [Entwickler](entwickler/README.md) | wer Module baut oder den Kern erweitert | Modul-Manifest, Modul bauen, Code-Module, Agenten-API, Ereignisse, Kern als Paket, Kern entwickeln, Technik im Einzelnen |

## Als PDF

Jeder Teil liegt als PDF am [neuesten Release](https://github.com/Stefan39/cockpit/releases/latest), unter „Assets“:
`cockpit-handbuch-<teil>-<version>.pdf` mit `benutzer`, `admin`, `betreuer` oder `entwickler`. Es gehört zu genau dieser Version des
Cockpits; ältere Fassungen liegen an den früheren Releases, ab der ersten Version nach 2.14.0.

Selbst drucken, etwa um Änderungen vor dem Release anzusehen:

```bash
npm ci
npx playwright install chromium-headless-shell   # einmalig
npm run handbuch-pdf                             # alle vier Teile nach handbuch-pdf/
npm run handbuch-pdf -- --teil admin --ziel /tmp/handbuch
```

Ein vorhandenes Chromium nennt `HANDBUCH_BROWSER_PFAD`. Auf der Titelseite steht das Datum des letzten Commits, `HANDBUCH_STAND=2027-01-31`
setzt ein anderes. Verweise ins Repo zeigen auf den Tag der Version in `package.json`; vor dem Release gibt es ihn noch nicht.

Die Tests mit echtem Browser (`test/handbuch-pdf-browser.test.ts`) überspringt `npm test`, wenn das volle Chromium fehlt. Sie brauchen
`npx playwright install chromium` oder `HANDBUCH_BROWSER_PFAD` mit dem Pfad der Headless-Shell; die Shell allein genügt ohne die Variable nicht.

## Weitere Dokumente

- [Installation](../installation.md): eine Instanz aufsetzen, aktualisieren, zurückrollen
- [Modul-Manifest](../modul-manifest.md) und [Modul-Vertrag](../modul-vertrag.md): wie ein Modul sich beschreibt
- [Modulcode](../modul-code.md): Module mit eigenem Code
- [Agenten-API](../agenten-api.md), [Koordinator-API](../koordinator-api.md) und [Pipeline-API](../pipeline-api.md)
- [Der Kern als Abhängigkeit](../erweiterungen.md)
- [Architektur-Leitplanken](../architektur-leitplanken.md) und [ADRs](../adr/README.md)

Bilder für das Handbuch liegen in [`bilder/`](bilder/); wie sie entstehen, steht unter [Bilder erneuern](entwickler/bilder.md).
