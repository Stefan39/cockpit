# ADRs

Die verbindliche Architekturentscheidung für dieses Projekt lebt in der Wissensbasis, nicht hier:

- Betriebs-Cockpit der KI-Automatisierungs-Box (Architektur-Vorschlag)
- Playbook: Projekt Cockpit aufsetzen

Bei Widerspruch zwischen Code/Doku hier und der ADR in der Wissensbasis gilt die ADR (siehe `docs/architektur-leitplanken.md`). Dieser Ordner ist für spätere, kleinere technische Einzelentscheidungen vorgesehen, die keine eigene Nachtrag-Runde in der Wissensbasis brauchen (z. B. "warum dieser Migrations-Runner statt eines Frameworks").

## Bestehende Entscheidungen

- [0001 — Der Digest kommt aus der Umgebung, die Version aus dem Build](0001-digest-aus-der-umgebung.md)
- [0002 — Freigabemodus „direkt": die Bestätigung im Cockpit ist die Freigabe](0002-freigabe-direkt.md)
- [0003 — Freigabemodus „automatisch": das Cockpit stellt den Antrag selbst](0003-update-automatisch.md)
- [0004 — Module als Pakete mit Manifest, Installation durch einen offenen Installer](0004-module-als-pakete-mit-manifest.md)
