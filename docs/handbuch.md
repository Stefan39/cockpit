# cockpit

Das Cockpit ist die Oberfläche für einen Betrieb, der mit n8n und KI-Agenten arbeitet. Es läuft als eigener Dienst neben n8n, PostgreSQL
und Caddy. Aufbau und Grenzen stehen in den [Architektur-Leitplanken](architektur-leitplanken.md).

Das Handbuch ist nach Zielgruppen gegliedert. Der Einstieg ist [`docs/handbuch/README.md`](handbuch/README.md); diese Seite verweist
auf die Kapitel.

## So sieht es aus

![Das Cockpit: Übersicht, Antwort freigeben, Auswahl treffen, KI-Verbrauch, Agenten](bilder/cockpit-demo.gif)

Alle Bilder stammen aus einer lokalen Demo-Instanz mit erfundenen Daten (`./dev demo`, dann `./dev vorschau`):
[Übersicht](bilder/uebersicht.png) · [Eingang: Antwort freigeben](bilder/eingang-detail.png) ·
[Auswahl: entscheiden](bilder/auswahl-entscheidung.png) · [KI-Verbrauch je Projekt](bilder/ki-verbrauch.png) ·
[Agenten](bilder/agenten.png). Neue Bilder entstehen aus derselben Demo; der Seed ist wiederholbar und hat einen Test
(`test/demo-daten-datenbank.test.ts`).

## Kapitel

| Teil | Für wen | Kapitel |
| --- | --- | --- |
| [Benutzer](handbuch/benutzer/README.md) | Mitarbeiter und Betriebs-Admins im Alltag | Anmelden, Navigation, Dashboard, Posteingang und Meldungen, Freigaben, Chat, Agenten, Mein Konto, Handy |
| [Administratoren](handbuch/admin/README.md) | Betriebs-Admin einer Instanz | Überblick, Einladen, Benutzer, Rollen, Zugriff des Betreuers, Module, Updates, Kanäle, Logo, Navigation, Dashboards |
| [Betreuer](handbuch/betreuer/README.md) | wer eine Instanz aufsetzt und betreut | Installation, Ersteinrichtung mit Installer, KI-System und Agenten anbinden, Betrieb und Updates, Wiederherstellung |
| [Entwickler](handbuch/entwickler/README.md) | wer Module baut oder den Kern erweitert | Modul-Manifest, Modul bauen, Code-Module, Agenten-API, Ereignisse, Kern als Paket, Kern entwickeln, Technik im Einzelnen |
