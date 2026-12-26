# Handbuch für Administratoren

[Zurück zum Handbuch](../README.md)

Als **Betriebs-Admin** verwalten Sie das Cockpit für Ihren Betrieb: Sie laden Mitarbeiter ein, vergeben Rechte, fügen Module hinzu
und bestimmen, was Ihr Betreuer sehen darf. Technisches Vorwissen brauchen Sie dafür nicht.

Um die Technik kümmert sich Ihr **Betreuer**: Er richtet den Server ein, sichert die Daten und spielt neue Versionen des Cockpits ein.
Die Liste Ihrer Mitarbeiter sieht er nicht, und die Inhalte Ihrer Module nur, wenn Sie es erlauben. **Den Chat „Team“ kann er aber
mitlesen.**

Wie Sie im Alltag mit dem Cockpit arbeiten, steht im [Handbuch für Benutzer](../benutzer/README.md). Hier geht es nur um das
Verwalten.

## So kommen Sie hinein

Den ersten Betriebs-Admin lädt der Betreuer ein. Sie bekommen eine E-Mail mit einem Link, der 3 Stunden gilt. Wie Sie ihn einlösen
und den zweiten Faktor einrichten, steht unter [Anmelden](../benutzer/anmelden.md#zum-ersten-mal-anmelden). Danach hilft die
[Reihenfolge für den Anfang](verwaltung.md#womit-sie-anfangen).

## Begriffe für das Verwalten

Begriffe wie Agent, Vorgang und Dashboard erklärt das [Handbuch für Benutzer](../benutzer/README.md#die-wichtigsten-begriffe).
Dazu kommen:

| Begriff | Bedeutung |
| --- | --- |
| **Modul** | Eine Erweiterung für ein Thema, zum Beispiel „Anfragen“. Ihre Mitarbeiter sehen sie als Bereich im Menü. |
| **Fachmodul** | Ein Modul mit Inhalten Ihres Betriebs, etwa Anfragen. Technische Module zeigen nur, wie es Server und Agenten geht. |
| **Widget** | Ein Kasten auf einem Dashboard. |
| **Instanz** | Das Cockpit Ihres Betriebs mit seinen eigenen Daten. |
| **Rolle** | Legt fest, was ein Konto darf. Jedes Konto ist Mitarbeiter oder Betriebs-Admin, dazu kommen eigene Rollen. |
| **Recht** | Eine einzelne Erlaubnis, etwa „Benutzer sehen“. Rollen bündeln Rechte. |
| **Zweiter Faktor** | Der zusätzliche Nachweis beim Anmelden: ein Passkey (Fingerabdruck, Gesicht oder PIN des Geräts) oder der Code einer App. |
| **Installer** | Ein Hilfsprogramm auf dem Server, das Module prüft und einspielt. Ihr Betreuer richtet es ein. |
| **Token** | Ein langer, geheimer Schlüssel, mit dem sich ein Agent beim Cockpit ausweist. |
| **Lizenz** | Regelt, ob ein Modul gekauft oder gemietet ist und wie lange es läuft. |
| **Protokoll** | Das Verzeichnis, in dem das Cockpit wichtige Änderungen dauerhaft festhält. |

## Erste Aufgaben

- [Die Verwaltung im Überblick](verwaltung.md)
- [Mitarbeiter einladen](einladungen.md)

## Personen und Rechte

- [Benutzer verwalten](benutzer.md)
- [Rollen und Rechte](rollen.md)
- [Was der Betreuer sehen darf](betreuer-zugriff.md)
- [Vertretung auf Zeit](vertretung.md)

## Module

- [Module hinzufügen und einrichten](module.md)
- [Mit Modulen arbeiten](module-bedienen.md)

## Betrieb und Updates

- [Updates](updates.md)
- [Kanäle: Meldungen an Postfach, Slack oder Telegram](kanaele.md)
- [Was das Cockpit festhält](protokoll.md)
- [Was beim Löschen geschieht](nie-loeschen.md)

## Aussehen

- [Logo und Darstellung](erscheinungsbild.md)
- [Navigation einrichten](navigation.md)
- [Dashboards der Rollen](dashboards.md)
