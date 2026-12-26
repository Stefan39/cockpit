# Betriebs-Admins betreuen

[Zurück zum Handbuch](../README.md)

Die Mitarbeiter eines Kunden sehen Sie als Betreuer nicht. Damit sich kein Betrieb aussperrt, gibt es einen Notweg: Unter
**Verwaltung → Betriebs-Admins** sehen Sie die Betriebs-Admins und helfen, wenn einer seinen Zugang verloren hat.

![Die Seite Betriebs-Admins unter Verwaltung](../bilder/verwaltung-betriebs-admins-desktop.png)

## Den Zugang wiederherstellen

Voraussetzung ist ein eingerichteter Mailversand, denn der Link geht nur per Mail an den Betriebs-Admin. Sie bekommen ihn nie zu sehen.

1. Wählen Sie beim Betriebs-Admin **Zugang wiederherstellen**. Ihre Anmeldung darf höchstens 15 Minuten alt sein.
2. Bestätigen Sie auf der nächsten Seite.
3. Der Betriebs-Admin bekommt den Link, vergibt ein neues Passwort und richtet einen neuen zweiten Faktor ein. Der Link gilt 3 Stunden
   und nur einmal.

Alle Betriebs-Admins bekommen dazu eine Sicherheitsmail, und der Vorgang steht im Protokoll. Ohne Mailversand bleibt am Server der
Befehl `entsperren` ([Server-Kommando](befehle.md)).

## Einen Betriebs-Admin einladen

Das geht nur, solange es keinen aktiven Betriebs-Admin gibt, etwa bei einer neuen Instanz. Gibt es schon einen, lädt er weitere selbst
ein. Ein Betriebs-Admin, der sich ausgesperrt hat, zählt als aktiv; stellen Sie seinen Zugang wieder her.

Die Regeln im Einzelnen stehen unter [Rollen](../entwickler/technik/rollen.md).
