# Status

[Zurück zum Handbuch](../README.md)

## Status

Grundgerüst aus Epic E1 (COPI-8). Auth-Grundlage aus E2 (COPI-10): Better Auth
mit Argon2id, Datenbank-Sitzungen, Erststart-Bootstrap und TOTP-Pflicht.
Rollenmodell, E-Mail-Einladung und Mailversand aus E2 (COPI-11). Anmeldung mit
zweitem Faktor, Sitzungspflicht und eigene Ratenbegrenzung aus E2 (COPI-13).
Betreuer-Rolle (höchstens einer, dauerhaft, übergebbar) aus E2 (COPI-22).
Protokoll der Sicherheitsereignisse (nur anhängen) aus E2 (COPI-23). Server-Kommando
und korrigierter Build-Pfad des Images aus E2 (COPI-24). „Zweiter Faktor aktiv" aus einer
Quelle, Vorbereitung der Passkeys, aus E2 (COPI-25). Passkey (WebAuthn) als zweiter
Faktor einrichten aus E2 (COPI-26), Anmeldung mit Passkey im zweiten Schritt aus E2 (COPI-27),
Entsperrung bei verlorenem zweitem Faktor per Server-Kommando aus E2 (COPI-28). E2-Abnahme
(Ende-zu-Ende-Ablauf und „jede Route ohne zweiten Faktor zu" über alle Routen) aus E2 (COPI-29). Layout-Grundlage aus E1 (COPI-30): Tailwind-Build
im Image, Basis-Layout, alle vorhandenen Seiten gestaltet. Beständiges Auth-Geheimnis in der Entwicklung
(COPI-32): TOTP-Konten und Sitzungen überstehen einen Neustart. Lokaler Dev-Stack aus einer Hand
(COPI-33): `./dev up` und `./dev down` starten und beenden Container, Migration, Assets und Server
samt Aufräumen; die Container starten nicht mehr von selbst mit Docker Desktop. Schema des Zustandsbilds aus E3
(COPI-34): `wache`, `befund`, `agent`, `instanz` und `eingriff` mit den Regeln der Update-Kette in der Datenbank.
Zugang der Agenten-API aus E3 (COPI-35): Bearer-Token je Zugang, angelegt und widerrufen per Server-Kommando, eine
benannte Ausnahme im zentralen Tor für `/intern`. Befund und Herzschlag aus E3 (COPI-36): `POST /intern/befund`
und die Zeitlogik, die eine ausbleibende Wache gelb werden lässt. Übersicht aus E3 (COPI-37): Klartext-Status und
Agentenkacheln, für Kunden nur aus kundensichtbaren Befunden, für den Betreuer mit Rohbefunden; dazu der optionale
Anzeigename einer Wache. Inventar und Seiten aus E3 (COPI-38): `PUT /intern/agenten` ersetzt das Inventar der Agenten
als Ganzes (alles oder nichts), die Seiten Agenten und Zeitplan zeigen es lesend; dazu eine Navigation mit Abmelden auf
den angemeldeten Seiten. Versionen aus E3 (COPI-39): das Cockpit meldet beim Start Version (gebacken) und Digest (aus
der Umgebung) nach `cockpit.instanz`; Verwaltung → Updates zeigt dem Betreuer Digests und Versionen, allen anderen einen
Klartextsatz. App-Rahmen wie im Prototyp aus E3 (COPI-43): Seitenleiste bzw. Schublade, Instanzname, Dark Mode
ohne Skript, die Übersicht mit kompakten Kacheln und „Letzte Meldungen", die Seite Meldungen (Wechsel der Befunde,
Suche, Filter). Update-Antrag aus E3 (COPI-40): nur der Betreuer beantragt unter Verwaltung → Updates ein Update, mit
Bestätigungsschritt, strenger Digest-Prüfung und CSRF-Schutz; das Cockpit schreibt nur die Zeile `cockpit.eingriff` und
den Protokolleintrag, höchstens ein offener Antrag, zurückziehen bis zur Freigabe. Lebenszyklus der Eingriffe aus E3
(COPI-41): der Admin-Agent liest und schaltet über die Agenten-API (freigegeben mit Ziel-Version, läuft, fehlgeschlagen),
`erledigt` setzt nur das Cockpit selbst, wenn es sich mit Ziel-Digest und Ziel-Version meldet; `haengt` nach 15 Minuten;
dazu die Protokollarten als Tabelle statt als Liste in einer Bedingung. **E3-Abnahme (COPI-42): Epic E3 ist
abgeschlossen** — ein durchgehender Ablauf entlang der Epic-DoD (gestoppter Container als Kachel, ausbleibende Wache gelb,
Update-Antrag bis `erledigt` und bis zum Fehlschlag) und der Vertrag [`docs/agenten-api.md`](../../agenten-api.md) für
`agent-blueprints`. Nachträge zu E2: die Seite Benutzer (COPI-45), Konten bearbeiten — Name, Rolle, entfernen, zweiten
Faktor zurücksetzen, mit frischer Anmeldung und signierter Bestätigung (COPI-46) — und die E-Mail-Adresse ändern mit
Bestätigung per Link (COPI-47). **E4 (COPI-52 bis COPI-61):** der Chat mit Assistenten- und Team-Kanal, Koordinator
per signiertem Webhook und Agenten-API, Server-Sent Events, Tageslimit, installierbare App, Web Push und E-Mail-Zweitkanal,
dazu „nie löschen, nur markieren" für alle Nachweisdaten (COPI-62); Vertrag für `agent-koordinator` in
[`docs/koordinator-api.md`](../../koordinator-api.md). Den Nachweis auf echten Geräten führt FEWOTEST-69.
Modul-Registry aus E5 (COPI-77): `cockpit.modul` mit Versionierung und Unveränderlichkeit je Zeile, der geprüfte
`cockpit:`-Block (Schema für alle fünf Ansichtstypen, umgesetzt `liste-detail` und seit COPI-98 `kennzahlen`), die Katalogprüfung gegen
die Datenbank (View, Pflichtspalten, `text_intern` nur für den Betreuer) und das Server-Kommando `modul-einspielen`.
Die Modulseiten mit dem Ansichtstyp Liste+Detail (COPI-78) und der Vertrag für Fachmodule
[`docs/modul-vertrag.md`](../../modul-vertrag.md) (COPI-79); die übrigen drei Ansichtstypen und Eingriffe aus
Modulseiten sind offen.
