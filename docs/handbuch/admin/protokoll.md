# Was das Cockpit festhält

[Zurück zum Handbuch](../README.md)

Wichtige Vorgänge schreibt das Cockpit in ein Protokoll. So lässt sich später klären, wer was getan hat, zum Beispiel wenn jemand
unerwartet Zugriff hatte. Niemand kann Einträge ändern oder löschen, auch Sie und Ihr Betreuer nicht über das Cockpit.

## Was im Protokoll steht

- **Zugang:** Anmeldungen, Fehlversuche, verschickte und zurückgezogene Einladungen, Änderungen am zweiten Faktor und dabei beendete
  Anmeldungen
- **Konten und Rechte:** geänderte Namen und Adressen, entfernte Konten, eigene Rollen, der Zugriff des Betreuers und Vertretungen
- **Arbeit mit Modulen:** Freigaben, Entscheidungen, übernommene Vorgänge, Aufträge und heruntergeladene Anhänge
- **Technik:** Updates, installierte Module, geänderte Einstellungen, Kanäle und Tokens

Zu jedem Eintrag gehören der Zeitpunkt und das Konto. **Nicht im Protokoll** stehen Passwörter, E-Mail-Adressen und der Inhalt
von geheimen Einstellungen.

## Welche Sicherheitsmails Sie bekommen

Bei wichtigen Vorgängen schickt das Cockpit von selbst eine E-Mail, sofern der Versand eingerichtet ist. Abschalten lässt sich das
nicht. **Haben Sie den Vorgang nicht erwartet, melden Sie sich sofort beim Betreuer.**

| Betreff | Wann sie kommt |
| --- | --- |
| **Neue Anmeldung in Ihrem Cockpit-Zugang** | nach jeder Anmeldung mit Ihrem Konto |
| **Neuer Passkey …**, **Neue Ersatzcodes …**, **Passwort … geändert**, **Zweiter Faktor … zurückgesetzt** und ähnliche | wenn sich an Ihrer eigenen Anmeldung etwas ändert; die über das Zurücksetzen nur, wenn jemand Ihren Faktor unter [Benutzer](benutzer.md) zurücksetzt |
| **Änderung Ihrer E-Mail-Adresse im Cockpit** | wenn für Ihr Konto eine neue Adresse eingetragen wurde |
| **Weiterer Betriebs-Admin eingeladen**, **Neuer Betriebs-Admin** | wenn ein Betriebs-Admin eingeladen wird und wenn die Person annimmt |
| **Zugang eines Betriebs-Admins wurde wiederhergestellt** | wenn der Zugang eines Betriebs-Admins zurückgesetzt wird, durch den Betreuer in der Verwaltung oder am Server |
| **Betriebs-Admin entfernt** | wenn das Konto eines Betriebs-Admins [entfernt](benutzer.md#ein-konto-entfernen) wurde |
| **Neue Person in der Betreuung**, **Betreuer-Person gesperrt** | wenn jemand zur Betreuung dazukommt oder gesperrt wird |
| **Vertretung des Betriebs-Admins erteilt** oder **beendet** | wenn eine [Vertretung](vertretung.md) beginnt oder vorzeitig endet |
| **Aktion der Vertretung des Betriebs-Admins** | wenn die Vertretung jemanden einlädt, einen zweiten Faktor zurücksetzt oder eine Adresse ändern will |
| **Neues Agenten-Token in Ihrem Cockpit** | wenn ein neues [Token](module.md#agenten-anbinden) erzeugt wurde |

Die ersten drei Zeilen betreffen Ihr eigenes Konto, Ihre Mitarbeiter bekommen sie für ihres. Alles andere geht an alle Betriebs-Admins.

**Gesperrte und entfernte Konten bekommen keine Sicherheitsmails.** Gesperrt ist ein Konto, dessen zweiter Faktor zurückgesetzt und noch nicht neu
eingerichtet ist. Nur eine Sicherheitsmail erreicht es trotzdem: die, dass sein zweiter Faktor zurückgesetzt wurde. So fällt es auf, wenn
jemand das zu Unrecht tut. Diese Mail gibt es nur beim Zurücksetzen unter [Benutzer](benutzer.md). Setzt die Betreuung einen
Betriebs-Admin auf der Seite **Betriebs-Admins** zurück, bekommt er nur die Mail mit dem Link; beim Befehl `entsperren` am Server bekommt das betroffene Konto keine Mail.
Die E-Mail mit einem Link zur Wiederherstellung oder zur Bestätigung einer neuen Adresse kommt ebenfalls an.

## Wo Sie nachsehen

Eine Seite, auf der Sie im ganzen Protokoll blättern, gibt es nicht. Einzelne Angaben sehen Sie hier:

| Was Sie wissen wollen | Wo es steht |
| --- | --- |
| Wann hat sich jemand zuletzt angemeldet? | **Verwaltung → Benutzer** |
| Was hat sich an meiner eigenen Anmeldung geändert? | **Mein Konto → Verwalten**, unter „Letzte Änderungen“ |
| Wer hat eine Entscheidung getroffen? | im Eintrag selbst, unter „Verlauf der Entscheidungen“ |
| Wer hat einen Vorgang übernommen? | oben im Eintrag, solange er übernommen ist |

Brauchen Sie mehr, etwa nach einem Verdacht, wenden Sie sich an Ihren Betreuer. Nennen Sie ihm den Zeitraum und das Konto, um das
es geht.
