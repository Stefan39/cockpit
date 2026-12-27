# Betriebs-Admins betreuen

[Zurück zum Handbuch](../README.md)

Die Mitarbeiter eines Kunden sehen Sie als Betreuer nicht. Damit sich kein Betrieb aussperrt, gibt es einen Notweg: Unter
**Verwaltung → Betriebs-Admins** sehen Sie die Betriebs-Admins. Sie helfen, wenn einer seinen Zugang verloren hat, und Sie
entfernen das Konto, wenn jemand den Betrieb verlässt.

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

**Nehmen Sie diesen Knopf nicht, wenn die Person keinen Zugang mehr haben soll.** Denn der Link geht an ihr Postfach. Dann
[entfernen Sie das Konto](#wenn-ein-betriebs-admin-geht).

Die anderen Betriebs-Admins mit Zugang bekommen dazu eine Sicherheitsmail, und der Vorgang steht im Protokoll. Das zurückgesetzte
Konto bekommt nur die Mail mit dem Link. Ohne Mailversand bleibt am Server der Befehl `entsperren`
([Server-Kommando](befehle.md#zweiter-faktor-verloren)).

## Wenn ein Betriebs-Admin geht

Verlässt ein Betriebs-Admin den Betrieb oder hat ein Fremder eine Einladung als Betriebs-Admin angenommen, entfernen Sie das Konto.
Ein anderer Betriebs-Admin kann das auch selbst, unter [Benutzer](../admin/benutzer.md#wenn-ein-betriebs-admin-den-betrieb-verlässt).
Ein Mailversand ist dafür nicht nötig.

1. Vergewissern Sie sich über einen bekannten Weg, etwa am Telefon, dass der Auftrag wirklich vom Betrieb kommt.
2. Wählen Sie beim Betriebs-Admin **Konto entfernen**. Liegt Ihre Anmeldung länger als 15 Minuten zurück,
   [bestätigen Sie zuerst, dass Sie es sind](sicherheit.md#bestätigung-bei-heiklen-aktionen).
3. Wählen Sie auf der nächsten Seite **Bestätigen**.

Die Person ist sofort überall abgemeldet und kommt nicht mehr hinein. Rückgängig machen lässt sich das nicht. Mit dem Konto verfällt,
was die Person angestoßen hat:

- die offenen Einladungen, die sie verschickt hat,
- die Links zur Wiederherstellung, die sie für andere ausgestellt hat. Diese Konten bleiben gesperrt, bis sie jemand neu zurücksetzt.
- die noch offenen Änderungen einer E-Mail-Adresse, die sie beantragt hat.

Ist Mailversand eingerichtet, bekommen die anderen Betriebs-Admins die Sicherheitsmail **Betriebs-Admin entfernt**.

**Was weiter gilt:** Kannte die Person Token, die am Server erzeugt wurden, widerrufen Sie diese mit `api-token-widerrufen` und legen
neue an ([Server-Kommando](befehle.md)). Was der Betrieb selbst prüft, steht im Handbuch für Administratoren unter
[Was Sie danach prüfen](../admin/benutzer.md#was-sie-danach-prüfen).

### Ein Betriebs-Admin mit Zugang muss bleiben

Ohne ihn könnte im Betrieb niemand mehr einladen, Konten verwalten oder festlegen, was Sie sehen. Deshalb lehnt das Cockpit ab, wenn
nach dem Entfernen kein anderer Betriebs-Admin mit eingerichtetem zweitem Faktor bliebe: „Das ist der letzte Betriebs-Admin mit
Zugang. Laden Sie zuerst einen weiteren ein.“ Ein gesperrtes Konto oder eines, dessen Einrichtung noch offen ist, zählt nicht. Nur
der Hauptbetreuer auf der Betreiber-Instanz darf auch den letzten entfernen.

### Wenn der einzige Betriebs-Admin gegangen ist

Als Hauptbetreuer auf der Betreiber-Instanz brauchen Sie diesen Umweg nicht: Entfernen Sie das Konto [wie oben](#wenn-ein-betriebs-admin-geht),
auch als letztes, und [laden Sie die neue Person ein](#einen-betriebs-admin-einladen).

Sonst können Sie in der Verwaltung keinen neuen einladen, solange das alte Konto besteht, und entfernen lässt es sich noch nicht.
Gehen Sie so vor:

1. Sperren Sie das alte Konto am Server:

   ```bash
   docker compose exec cockpit node dist/cli/index.js entsperren --konto <adresse>
   ```

   Passwort, zweite Faktoren und Sitzungen des Kontos gelten sofort nicht mehr. Niemand bekommt eine Sicherheitsmail, das sagt der
   Befehl auch. **Den angezeigten Link benutzen Sie nicht und geben ihn nicht weiter.** Er verfällt nach 3 Stunden.

   Einladungen und Links, die die Person vorher verschickt hat, gelten noch, bis das Konto entfernt ist. Einladungen an
   Betriebs-Admins ziehen Sie [unten auf der Seite](#offene-einladungen) zurück.
2. Laden Sie die neue Person am Server ein und übergeben Sie ihr den Link persönlich:

   ```bash
   docker compose exec cockpit node dist/cli/index.js einladung --email <adresse> --rolle betriebs_admin
   ```

3. Sobald sie Passwort und zweiten Faktor eingerichtet hat, entfernen Sie das alte Konto wie oben. Die neue Person kann das auch
   selbst.

## Offene Einladungen

Unten auf der Seite stehen die Einladungen an Betriebs-Admins, die noch niemand angenommen hat. Kennt der Betrieb eine davon nicht,
wählen Sie **Zurückziehen**. Der Link gilt dann sofort nicht mehr. Einladungen an Mitarbeiter zieht ein Betriebs-Admin unter
**Benutzer** zurück.

## Einen Betriebs-Admin einladen

Das geht nur, solange es keinen aktiven Betriebs-Admin gibt, etwa bei einer neuen Instanz. Gibt es schon einen, lädt er weitere selbst
ein. Ein Betriebs-Admin, der sich ausgesperrt hat, zählt als aktiv; stellen Sie seinen Zugang wieder her. Ist er nicht mehr
da, steht oben, was zu tun ist, [wenn der einzige Betriebs-Admin gegangen ist](#wenn-der-einzige-betriebs-admin-gegangen-ist).

Ohne eingerichteten Mailversand steht statt des Knopfs zum Einladen der Satz „Einladen geht erst, wenn der E-Mail-Versand eingerichtet
ist. …“. Er nennt die Variablen `SMTP_HOST`, `SMTP_FROM` und `COCKPIT_DOMAIN`. Setzen Sie sie und starten Sie das Cockpit neu.

Die Regeln im Einzelnen stehen unter [Rollen](../entwickler/technik/rollen.md).
