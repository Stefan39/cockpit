# Kanäle: Meldungen an Postfach, Slack oder Telegram

[Zurück zum Handbuch](../README.md)

Das Cockpit zeigt Meldungen immer im Posteingang oben rechts. Zusätzlich kann es sie an einen **Kanal** schicken, den mehrere Personen
lesen: ein gemeinsames Postfach, einen Slack-Kanal oder einen Telegram-Chat. Was jede Person für sich selbst per E-Mail oder auf das
Handy bekommt, wählt sie unter [Mein Konto](../benutzer/mein-konto.md).

In den Nachrichten steht nur, was geschehen ist, und ein Link ins Cockpit. Inhalte, etwa aus einer Anfrage, stehen nie darin.

Oben auf der Seite steht **Mail (SMTP)**. So heißt der Zugang, über den das Cockpit E-Mails verschickt. Mit **Testmail an mich
senden** prüfen Sie, ob das klappt.

## Einen Kanal anlegen

![Die Seite Kanäle: oben die Testmail, darunter der Kanal „Team-Postfach“, das Formular „Kanal anlegen“ und die Tabelle „Regeln“](../bilder/admin-kanaele-desktop.png)

1. Öffnen Sie **Verwaltung → Kanäle** und gehen Sie zu **Kanal anlegen**.
2. Wählen Sie die **Art** und geben Sie dem Kanal einen **Namen**, etwa „Team-Postfach“.
3. Füllen Sie je nach Art diese Felder aus:

| Art | Adresse oder Chat-ID | Geheimnis |
| --- | --- | --- |
| **Mail** | die E-Mail-Adresse des Postfachs | leer lassen |
| **Slack** | leer lassen | die Webhook-Adresse. Slack zeigt sie beim Einrichten an, sie beginnt mit `https://hooks.slack.com/services/`. |
| **Telegram** | die Nummer des Chats | das Token des Bots. Telegram zeigt es, wenn Sie dort einen Bot anlegen. |

4. Wählen Sie **Kanal anlegen**.
5. Wählen Sie beim neuen Kanal **Testnachricht senden** und sehen Sie nach, ob sie ankommt.

Das Geheimnis zeigt das Cockpit nie wieder an. Hat es sich geändert, legen Sie den Kanal neu an und entfernen den alten.

## Bestimmen, was gemeldet wird

Ein neuer Kanal bekommt noch nichts. Unter **Regeln** stehen alle Ereignisse mit einem Kästchen je Kanal.

1. Setzen Sie einen Haken, wo ein Ereignis an den Kanal gehen soll, zum Beispiel „Modul-Update verfügbar“ an das Team-Postfach.
2. Wählen Sie **Regeln speichern**.

Bringt ein Modul eigene Ereignisse mit, stehen sie unten in der Tabelle. Vor dem Ereignis steht der Name des Moduls, etwa
„Zeiterfassung: Neuer Eintrag“. Nennt das Ereignis das Modul schon selbst, steht der Name nicht doppelt da. Derselbe Name steht auch
in den Nachrichten an den Kanal.

## Einen Kanal entfernen

1. Wählen Sie beim Kanal **Entfernen**.
2. Lesen Sie die Rückfrage und wählen Sie **Kanal entfernen** oder **Abbrechen**.

Der Kanal bekommt dann keine Meldungen mehr, auch seine Regeln entfallen. Ein hinterlegtes Geheimnis lässt sich danach nicht mehr
verwenden. Für einen neuen Kanal geben Sie es neu ein.

## Wenn etwas nicht klappt

**„Mailversand ist in diesem Cockpit nicht eingerichtet. …“**
E-Mails gehen erst, wenn Ihr Betreuer den Versand auf dem Server einrichtet.

**Slack und Telegram sind ausgegraut.**
Auf dem Server fehlt ein Schlüssel, mit dem das Cockpit das Geheimnis sicher speichert. Den richtet Ihr Betreuer ein.

**„Der Test ist fehlgeschlagen (…).“**
In der Klammer steht ein kurzer Hinweis:

| Hinweis | Bedeutung |
| --- | --- |
| `slack-404` | Slack kennt die Webhook-Adresse nicht mehr. Legen Sie den Kanal mit einer neuen Adresse an. |
| `telegram-401` | Das Token des Bots stimmt nicht. |
| `zeitlimit` | Der Dienst hat nicht geantwortet. Versuchen Sie es später noch einmal. |

Bei anderen Hinweisen fragen Sie Ihren Betreuer.

**Eine Meldung kam nicht an.**
Das Cockpit versucht es bis zu dreimal. Danach steht sie nur noch im Posteingang. Prüfen Sie den Haken unter **Regeln** und schicken
Sie eine Testnachricht.
