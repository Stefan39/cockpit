# Ersteinrichtung: der Assistent

[Zurück zum Handbuch für Betreuer](README.md)

Nach dem ersten zweiten Faktor führt das Cockpit den Betreuer auf die Seite **Ersteinrichtung** (`/einrichtung`). Sie prüft, ob die Instanz so läuft, wie sie bei der Installation gedacht war. Es gibt keinen Zwang: Wer die Seite verlässt, findet auf der Übersicht den Hinweis „Einrichtung abschließen“, solange ein Pflichtschritt offen ist.

![Der Assistent auf dem Desktop](../bilder/betreuer-einrichtung-desktop.png)

![Der Assistent auf dem Telefon](../bilder/betreuer-einrichtung-mobil.png)

## Wer sie sieht

Jede gültige Betreuer-Person, der Hauptbetreuer wie weitere Betreuer. Betriebs-Admins und alle anderen bekommen die Adresse als unbekannte Seite (404). Die Seite zeigt nur und schreibt nichts; geschrieben wird erst, wenn Sie einen Schritt bestätigen, überspringen oder die Testmail senden.

## Die Schritte

| Schritt | Pflicht | Was er tut |
| --- | --- | --- |
| Domain bestätigen | ja | Zeigt `COCKPIT_DOMAIN` und vergleicht sie mit der Adresse, unter der Sie das Cockpit geöffnet haben. Stimmen sie nicht überein, steht eine Warnung da, und die Bestätigung ist erst unter der festgelegten Adresse möglich. Ohne `COCKPIT_DOMAIN` ist der Schritt nicht möglich. |
| Passkey einrichten | nein | Verweist auf Mein Konto. Hat Ihr Konto einen Passkey, gilt der Schritt als erledigt; ist die Authenticator-App aktiv, können Sie ihn überspringen. |
| SMTP-Testmail | ja | Schickt eine Testmail an Ihre Adresse. Erledigt ist der Schritt nur, wenn der Versand ohne Fehler hinausgeht. Scheitert er, steht ein kurzer Code da (`mail-fehler`), nie der Text des Mailservers. Ohne `SMTP_HOST` und `SMTP_FROM` ist der Schritt nicht möglich; SMTP lässt sich im Cockpit nicht ändern, sondern nur in der Umgebung der Installation. |
| KI-System prüfen | nein | Zeigt, ob der Koordinator-Agent angebunden ist (`COCKPIT_KOORDINATOR_URL` und `COCKPIT_KOORDINATOR_SECRET`). |
| Kanäle einrichten | nein | Verweist auf [Kanäle und Regeln](../admin/kanaele.md). |
| Betriebs-Admin einladen | nein | Verweist auf die Einladung. Auf der Instanz eines Kunden darf die Betreuung einen Betriebs-Admin nur einladen, solange es keinen aktiven gibt; ist einer da, gilt der Schritt als erledigt. |

Optionale Schritte lassen sich bestätigen („Als erledigt markieren“) oder überspringen; die Seite merkt sich den Unterschied. Pflichtschritte lassen sich nicht überspringen.

## Wann der Assistent abgeschlossen ist

Wenn Domain und SMTP-Testmail erledigt sind. Dann verschwindet der Hinweis auf der Übersicht, und nach dem ersten Faktor führt das Cockpit wieder auf die Übersicht. Ohne SMTP bleibt die Einrichtung deshalb offen, bis der Mailversand in der Umgebung gesetzt ist und die Instanz neu gestartet wurde. Die Seite bleibt erreichbar; die übrigen Schritte lassen sich jederzeit nachholen.

## Bestehende Instanzen

Eine Instanz, die beim Umstieg auf 2.0 schon einen aktivierten Benutzer hat, gilt als eingerichtet: die Migration trägt Domain und SMTP als erledigt ein (Weg `migration`). Der Assistent erscheint dort nicht.

## Betreiber-Instanz

Auf einer Instanz mit `COCKPIT_BETREIBER_INSTANZ=ja` verhält sich der Assistent gleich.
