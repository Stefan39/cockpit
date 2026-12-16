# Kanäle und Regeln

Das Cockpit meldet Ereignisse (zum Beispiel „Update verfügbar“ oder „Neue Anmeldung“) in der Glocke und, wenn Sie es einrichten, an **Kanäle**: ein Postfach, einen Slack-Kanal oder einen Telegram-Chat. Welches Ereignis an welchen Kanal geht, legen die **Regeln** fest. Was jede Person für sich per Mail oder Push bekommt, wählt sie selbst unter [Mein Konto](../benutzer/mein-konto.md).

[Zurück zum Handbuch für Administratoren](README.md)

## Wer das darf

Wer das Recht „Erscheinungsbild ändern“ hat: der Betreuer und der Betriebs-Admin. Alle anderen sehen die Seite nicht (die Adresse antwortet wie eine unbekannte Seite).

![Die Seite Kanäle unter Verwaltung](../bilder/admin-kanaele-desktop.png)

## Kanäle anlegen

Unter **Verwaltung → System → Kanäle** (`/verwaltung/system/kanaele`):

| Art | Was Sie angeben | Voraussetzung |
| --- | --- | --- |
| Mail | die Adresse eines Postfachs | Mailversand ist eingerichtet (`SMTP_HOST`, `SMTP_FROM`) |
| Slack | im Feld „Geheimnis“ die Webhook-Adresse (`https://hooks.slack.com/services/…`) | der Schlüssel der Instanz (`COCKPIT_SCHLUESSEL`) |
| Telegram | die Chat-ID (Zahl oder `@name`) und im Feld „Geheimnis“ das Token des Bots | der Schlüssel der Instanz |

- **Das Geheimnis** (Webhook, Token) wird verschlüsselt gespeichert und danach **nie wieder angezeigt**: das Feld bleibt leer, die Liste sagt nur „hinterlegt“. Es steht in keinem Log und in keiner Fehlermeldung. Zum Ändern legen Sie den Kanal neu an und entfernen den alten.
- **Ohne den Schlüssel der Instanz** sind Slack und Telegram ausgegraut und die Seite sagt, warum. Wer den Schlüssel setzt, steht unter [Geheimnisse](../betreuer/geheimnisse.md); das ist Aufgabe der Betreuung. Ein Mail-Kanal geht auch ohne.
- **Ohne Mailversand** gibt es keine Mail-Kanäle (und keine Mail an Personen), Ereignisse werden gespeichert und in der Glocke gezeigt.
- Jeder Kanal hat einen Namen (bis 60 Zeichen), mit dem er in der Liste und in den Regeln steht.

Eine Eingabe, die nicht passt (keine Adresse, ein Slack-Link von einer anderen Seite, ein Token in falscher Form), weist die Seite ab, ohne etwas zu speichern, und gibt das Geheimnis nicht zurück.

## Testen

- **Testmail an mich senden** schickt eine Testmail an Ihre eigene Adresse.
- **Testnachricht senden** am Kanal schickt eine feste Nachricht. Gelingt es, steht dort „abgeschickt“; sonst nur ein kurzer Code, etwa `slack-404` (Slack kennt die Adresse nicht mehr), `telegram-401` (das Token stimmt nicht) oder `zeitlimit` (keine Antwort in 10 Sekunden). Den Text der Antwort zeigt die Seite nie.

## Entfernen

**Entfernen** nimmt den Kanal aus der Liste und aus den Regeln. Gelöscht wird nichts: der Kanal ist nur als entfernt markiert, das Protokoll zeigt, wer ihn angelegt und entfernt hat. Zustellungen, die noch an ihn offen waren, enden mit `kanal-geloescht`.

## Regeln

Die Tabelle zeigt jedes Ereignis mit einem Kontrollkästchen je Kanal. **Regeln speichern** übernimmt die Auswahl; gespeichert wird nur, was sich ändert, und das Protokoll hält jede Änderung fest. Ohne Kanal steht dort „Legen Sie zuerst einen Kanal an“.

Jede Nachricht an einen Kanal nennt das Ereignis, einen Satz je nach Schwere und einen Link ins Cockpit, **nie Fachdaten**. Das gilt auch für die Ereignisse der Module (seit Cockpit 2.1, etwa „Neue Idee“): sie stehen mit ihrem Namen in der Tabelle der Regeln, der Kanal bekommt nur diesen Namen, nie den Titel, den das Modul mitschickt (etwa den Titel der Idee); den zeigt nur die Glocke.

## Wenn eine Zustellung scheitert

Das Cockpit versucht es bis zu dreimal (nach 1 und nach 5 Minuten). Fehler, die ein neuer Versuch nicht heilt (falsche Adresse, fehlender Schlüssel, entfernter Kanal), enden sofort. Ein ausfallender Kanal hält die anderen nicht auf, und was gemeldet werden sollte, ist dadurch nie rückgängig: das Ereignis steht in jedem Fall in der Glocke.

## Sicherheitsereignisse

Die Mail zu einem Sicherheitsereignis an das betroffene Konto (zum Beispiel „Neue Anmeldung“) ist fest und lässt sich weder hier noch unter Mein Konto abschalten.
