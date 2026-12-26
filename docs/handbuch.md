# cockpit

Betriebs-Cockpit der KI-Automatisierungs-Box — läuft als vierter Dienst neben `n8n`/PostgreSQL/Caddy in jeder Kundeninstanz. Node.js/TypeScript, Fastify, serverseitig gerendert. Details und Architekturgrenzen: [`docs/architektur-leitplanken.md`](architektur-leitplanken.md).

Das Handbuch ist nach Zielgruppen gegliedert. Der Einstieg ist [`docs/handbuch/README.md`](handbuch/README.md); diese Seite verweist auf die Kapitel.

## So sieht es aus

![Das Cockpit: Übersicht, Antwort freigeben, Auswahl treffen, KI-Verbrauch, Agenten](bilder/cockpit-demo.gif)

Alle Bilder stammen aus einer lokalen Demo-Instanz mit erfundenen Daten (`./dev demo`, dann `./dev vorschau`):
[Übersicht](bilder/uebersicht.png) · [Eingang: Antwort freigeben](bilder/eingang-detail.png) ·
[Auswahl: entscheiden](bilder/auswahl-entscheidung.png) · [KI-Verbrauch je Projekt](bilder/ki-verbrauch.png) ·
[Agenten](bilder/agenten.png). Neue Bilder entstehen aus derselben Demo; der Seed ist wiederholbar und hat einen Test
(`test/demo-daten-datenbank.test.ts`).

## Kapitel

| Teil | Kapitel |
| --- | --- |
| [Benutzer](handbuch/benutzer/README.md) | Anmelden, Navigation, Dashboard, Posteingang und Meldungen, Freigaben, Chat, Agenten, Mein Konto, Handy |
| [Administratoren](handbuch/admin/README.md) | Überblick, Einladen, Benutzer, Rollen, Zugriff des Betreuers, Module, Updates, Kanäle, Logo, Navigation, Dashboards |
| [Betreuer](handbuch/betreuer/README.md) | Konfiguration, Erststart, KI-System, Agenten, Schema und Migrationen, Geheimnisse, Sicherheit, Server-Kommando, Pipeline, Updates, Sicherung |
| [Entwickler](handbuch/entwickler/README.md) | Modul-Manifest, Modul bauen, Code-Module, Agenten-API, Lokal entwickeln, Oberfläche, Routen, Release, Struktur, Status |
