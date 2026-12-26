# Status

[Zurück zum Handbuch](../README.md)

Was der Kern heute kann, nach Bereichen. Wie die Teile umgesetzt sind, steht unter
[Technik im Einzelnen](README.md#technik-im-einzelnen).

## Anmeldung und Konten

- Better Auth mit Argon2id, Datenbank-Sitzungen, Erststart-Bootstrap und TOTP-Pflicht.
- Rollenmodell, E-Mail-Einladung und Mailversand.
- Anmeldung mit zweitem Faktor, Sitzungspflicht und eigene Ratenbegrenzung.
- Betreuer-Rolle: höchstens ein Hauptbetreuer, dauerhaft, übergebbar; dazu weitere Betreuer-Personen mit Ablauf und Sperre.
- Protokoll der Sicherheitsereignisse, nur anhängen.
- „Zweiter Faktor aktiv“ kommt aus einer Quelle. Ein Passkey (WebAuthn) lässt sich als zweiter Faktor einrichten und im
  zweiten Schritt der Anmeldung benutzen.
- Entsperrung bei verlorenem zweitem Faktor per Server-Kommando.
- Seite Benutzer, Konten bearbeiten: Name, Rolle, entfernen, zweiten Faktor zurücksetzen, mit frischer Anmeldung und signierter
  Bestätigung. Die E-Mail-Adresse ändern mit Bestätigung per Link.
- Durchgehender Test der Anmeldung: Ende-zu-Ende-Ablauf und „jede Route ohne zweiten Faktor zu“ über alle Routen.

## Oberfläche, Image und Entwicklung

- Grundgerüst des Dienstes, Server-Kommando und der Build-Pfad des Images.
- Layout-Grundlage: Tailwind-Build im Image, Basis-Layout, alle Seiten gestaltet.
- App-Rahmen: Seitenleiste bzw. Schublade, Instanzname, Dark Mode ohne Skript, die Übersicht mit kompakten Kacheln und
  „Letzte Meldungen“, die Seite Meldungen (Wechsel der Befunde, Suche, Filter).
- Beständiges Auth-Geheimnis in der Entwicklung: TOTP-Konten und Sitzungen überstehen einen Neustart.
- Lokaler Dev-Stack aus einer Hand: `./dev up` und `./dev down` starten und beenden Container, Migration, Assets und Server samt
  Aufräumen; die Container starten nicht von selbst mit Docker Desktop.

## Zustandsbild und Agenten-API

- Schema des [Zustandsbilds](technik/zustandsbild.md): `wache`, `befund`, `agent`, `instanz` und `eingriff` mit den Regeln der
  Update-Kette in der Datenbank.
- Zugang der Agenten-API: Bearer-Token je Zugang, angelegt und widerrufen per Server-Kommando, eine benannte Ausnahme im
  zentralen Tor für `/intern`.
- Befund und Herzschlag: `POST /intern/befund` und die Zeitlogik, die eine ausbleibende Wache gelb werden lässt.
- Übersicht: Klartext-Status und Agentenkacheln, für Kunden nur aus kundensichtbaren Befunden, für den Betreuer mit Rohbefunden;
  dazu der optionale Anzeigename einer Wache.
- Inventar: `PUT /intern/agenten` ersetzt das Inventar der Agenten als Ganzes (alles oder nichts), die Seiten Agenten und Zeitplan
  zeigen es lesend; dazu eine Navigation mit Abmelden auf den angemeldeten Seiten.
- Der Vertrag für `agent-blueprints` ist [`docs/agenten-api.md`](../../agenten-api.md).

## Versionen und Updates

- Das Cockpit meldet beim Start Version (gebacken) und Digest (aus der Umgebung) nach `cockpit.instanz`. Verwaltung → Updates zeigt
  dem Betreuer Digests und Versionen, allen anderen einen Klartextsatz.
- Update-Antrag: Nur der Betreuer beantragt unter Verwaltung → Updates ein Update, mit Bestätigungsschritt, strenger
  Digest-Prüfung und CSRF-Schutz. Das Cockpit schreibt nur die Zeile `cockpit.eingriff` und den Protokolleintrag; höchstens ein
  offener Antrag, zurückziehen bis zur Freigabe.
- Lebenszyklus der Eingriffe: Der Admin-Agent liest und schaltet über die Agenten-API (freigegeben mit Ziel-Version, läuft,
  fehlgeschlagen). `erledigt` setzt nur das Cockpit selbst, wenn es sich mit Ziel-Digest und Ziel-Version meldet; `haengt` nach
  15 Minuten. Die Protokollarten stehen in einer Tabelle statt als Liste in einer Bedingung.
- Durchgehender Test des Ablaufs: gestoppter Container als Kachel, ausbleibende Wache gelb, Update-Antrag bis `erledigt` und bis zum
  Fehlschlag.

## Chat und App

- Chat mit Assistenten- und Team-Kanal, Koordinator per signiertem Webhook und Agenten-API, Server-Sent Events, Tageslimit,
  installierbare App, Web Push und E-Mail-Zweitkanal.
- „Nie löschen, nur markieren“ für alle Nachweisdaten.
- Der Vertrag für `agent-koordinator` ist [`docs/koordinator-api.md`](../../koordinator-api.md).

## Module

- Modul-Registry: `cockpit.modul` mit Versionierung und Unveränderlichkeit je Zeile, der geprüfte `cockpit:`-Block (Schema für alle
  fünf Ansichtstypen, umgesetzt `liste-detail` und `kennzahlen`), die Katalogprüfung gegen die Datenbank (View, Pflichtspalten,
  `text_intern` nur für den Betreuer) und das Server-Kommando `modul-einspielen`.
- Die Modulseiten mit dem Ansichtstyp Liste+Detail und der Vertrag für Fachmodule
  [`docs/modul-vertrag.md`](../../modul-vertrag.md). Die übrigen drei Ansichtstypen
  (`verlauf`, `belegung`, `aufgaben`) sind offen.
- Eingriffe aus Modulseiten: übernehmen, Antwort freigeben, entscheiden, erfassen und beauftragen.
