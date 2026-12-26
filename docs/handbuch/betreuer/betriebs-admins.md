# Betriebs-Admins betreuen

[Zurück zum Handbuch](../README.md)

Die Mitarbeiter eines Kunden sehen Sie als Betreuer nicht. Damit sich kein Betrieb aussperrt, gibt es einen Notweg: Unter
**Verwaltung → Betriebs-Admins** sehen Sie die Betriebs-Admins und helfen, wenn einer seinen Zugang verloren hat.

![Die Seite Betriebs-Admins unter Verwaltung](../bilder/verwaltung-betriebs-admins-desktop.png)

## Den Zugang wiederherstellen

Voraussetzung ist ein eingerichteter Mailversand, denn der Link geht nur per Mail an den Betriebs-Admin. Sie bekommen ihn nie zu sehen.

1. Wählen Sie beim Betriebs-Admin **Zugang wiederherstellen**. Liegt Ihre Anmeldung länger als 15 Minuten zurück,
   [bestätigen Sie zuerst, dass Sie es sind](sicherheit.md#bestätigung-bei-heiklen-aktionen).
2. Bestätigen Sie auf der nächsten Seite.
3. Der Betriebs-Admin bekommt den Link, vergibt ein neues Passwort und richtet einen neuen zweiten Faktor ein. Der Link gilt 3 Stunden
   und nur einmal.

Lässt sich die Mail nicht verschicken, meldet die Seite das. Der Zugang ist dann trotzdem gesperrt, bis Sie das Zurücksetzen später
noch einmal auslösen.

**Nehmen Sie diesen Knopf nicht, wenn die Person keinen Zugang mehr haben soll.** Dann gilt der
[Weg am Server](#wenn-ein-betriebs-admin-geht).

Alle Betriebs-Admins bekommen dazu eine Sicherheitsmail, und der Vorgang steht im Protokoll. Ohne Mailversand bleibt am Server der
Befehl `entsperren` ([Server-Kommando](befehle.md)).

## Wenn ein Betriebs-Admin geht

Verlässt ein Betriebs-Admin den Betrieb oder hat ein Fremder eine Einladung als Betriebs-Admin angenommen, sperren Sie das Konto am
Server. Entfernen lässt es sich nicht. Den Knopf **Zugang wiederherstellen** nehmen Sie nur, wenn die Person ihr Postfach sicher nicht
mehr lesen kann, denn der Link geht dorthin.

1. Vergewissern Sie sich über einen bekannten Weg, etwa am Telefon, dass der Auftrag wirklich vom Betrieb kommt.
2. Führen Sie am Server aus:

   ```bash
   docker compose exec cockpit node dist/cli/index.js entsperren --konto <adresse>
   ```

   Passwort, zweite Faktoren und Sitzungen des Kontos gelten sofort nicht mehr. Dabei geht keine Mail hinaus, auch nicht an die anderen
   Betriebs-Admins. Sagen Sie ihnen selbst Bescheid. Spätere Sicherheitsmails an alle Betriebs-Admins bekommt das gesperrte Konto
   weiterhin.
3. Der Befehl zeigt einen Link zur Wiederherstellung. **Benutzen Sie ihn nicht und geben Sie ihn nicht weiter.** Er verfällt nach
   3 Stunden, das Konto bleibt danach gesperrt.
4. Machen Sie offene Einladungen ungültig, die der Betrieb nicht kennt. Dazu laden Sie dieselbe Adresse am Server noch einmal ein:

   ```bash
   docker compose exec cockpit node dist/cli/index.js einladung --email <adresse> --rolle betrieb_mitarbeiter
   ```

   Der alte Link gilt dann nicht mehr. Auch hier geht keine Mail hinaus, und den neuen Link benutzen Sie nicht. Meldet der Befehl, dass
   es für die Adresse schon einen Zugang gibt, wurde die Einladung angenommen. Einen Mitarbeiter entfernt dann der Betriebs-Admin, einen
   Betriebs-Admin sperren Sie wie in Schritt 2.
5. Kannte die Person Token, die am Server erzeugt wurden, widerrufen Sie diese mit `api-token-widerrufen` und legen neue an
   ([Server-Kommando](befehle.md)).
6. Hat die Person kurz vorher einen Mitarbeiter zurückgesetzt, kennt sie womöglich dessen Link. Ein Betriebs-Admin setzt den Mitarbeiter
   dann noch einmal zurück, damit der alte Link nicht mehr gilt. Gibt es keinen Betriebs-Admin mehr, geht das mit dem Befehl aus
   Schritt 2. Diesen Link übergeben Sie dem Mitarbeiter persönlich.

Was der Betrieb selbst prüft, steht im Handbuch für Administratoren unter
[Was Sie danach prüfen](../admin/benutzer.md#was-sie-danach-prüfen).

**War es der einzige Betriebs-Admin?** Das gesperrte Konto zählt weiter als aktiv, deshalb können Sie in der Verwaltung keinen neuen
einladen. Am Server geht es: `einladung --email <adresse> --rolle betriebs_admin`. Diesen Link übergeben Sie der neuen Person
persönlich.

## Einen Betriebs-Admin einladen

Das geht nur, solange es keinen aktiven Betriebs-Admin gibt, etwa bei einer neuen Instanz. Gibt es schon einen, lädt er weitere selbst
ein. Ein Betriebs-Admin, der sich ausgesperrt hat, zählt als aktiv; stellen Sie seinen Zugang wieder her. Ist er nicht mehr
da, hilft der [Weg am Server](#wenn-ein-betriebs-admin-geht).

Die Regeln im Einzelnen stehen unter [Rollen](../entwickler/technik/rollen.md).
