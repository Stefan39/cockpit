# Benutzer verwalten

[Zurück zum Handbuch](../README.md)

Unter **Verwaltung → Benutzer** sehen Sie, wer Zugang zu Ihrem Cockpit hat, auch die Personen der Betreuung. Von hier aus ändern
Sie Namen und Adressen, vergeben eigene Rollen, helfen bei einem verlorenen zweiten Faktor, entfernen Konten und ziehen
Einladungen zurück.

![Die Seite Benutzer: je Konto eine Karte mit Rolle, zweitem Faktor, Stand und letzter Anmeldung](../bilder/admin-benutzer-desktop.png)

## Was auf der Karte steht

| Stand | Bedeutung |
| --- | --- |
| **aktiv** | Die Person kann sich anmelden. |
| **Einrichtung offen** | Der zweite Faktor fehlt noch. Daneben steht, wann das Konto sonst verfällt. |
| **wird wiederhergestellt** | Der zweite Faktor wurde zurückgesetzt und noch nicht neu eingerichtet. |

Außerdem sehen Sie die Rolle, die Art des zweiten Faktors und wann sich die Person zuletzt angemeldet hat. Unter **Offene
Einladungen** steht, wer noch nicht angenommen hat und wie lange der Link gilt. Mit **Zurückziehen**
[nehmen Sie eine Einladung zurück](einladungen.md#eine-einladung-zurückziehen). Mit **Jemanden einladen** verschicken Sie eine
[neue Einladung](einladungen.md). Ist noch kein E-Mail-Versand eingerichtet, steht statt des Knopfs ein Satz dazu.

## Wen Sie bearbeiten können

Den Knopf **Bearbeiten** gibt es bei Mitarbeitern und bei anderen Betriebs-Admins:

- **Ihr eigenes Konto:** Passwort und zweiten Faktor ändern Sie unter [Mein Konto](../benutzer/mein-konto.md). Name und E-Mail-Adresse
  eines Betriebs-Admins lassen sich bisher nicht ändern, auch nicht dort.
- **Andere Betriebs-Admins** können Sie [entfernen](#ein-konto-entfernen), aber sonst nicht ändern. Hat einer seinen zweiten Faktor
  verloren, hilft Ihr Betreuer.
- **Personen der Betreuung** verwalten Sie unter [Was der Betreuer sehen darf](betreuer-zugriff.md).

Aus einem Mitarbeiter lässt sich kein Betriebs-Admin machen. Soll jemand mehr dürfen, geben Sie ihm eine
[eigene Rolle](rollen.md).

## Name oder E-Mail-Adresse ändern

1. Wählen Sie beim Konto **Bearbeiten**.
2. Tragen Sie den neuen Namen oder die neue Adresse ein und wählen Sie **Name ändern** oder **E-Mail-Adresse ändern**.
3. Liegt Ihre Anmeldung länger als 15 Minuten zurück, [bestätigen Sie zuerst, dass Sie es sind](verwaltung.md#bitte-bestätigen-sie-dass-sie-es-sind).
4. Prüfen Sie die Angaben auf der Seite „Bitte bestätigen“ und wählen Sie **Bestätigen**.

Der Name gilt sofort. Eine neue E-Mail-Adresse gilt erst, wenn die Person den Link öffnet, den das Cockpit an die neue Adresse
schickt. Dafür hat sie 24 Stunden. Bis dahin meldet sie sich mit der alten Adresse an, an die ebenfalls ein Hinweis geht.

## Eine eigene Rolle vergeben

Haben Sie unter [Rollen](rollen.md) eigene Rollen angelegt, stehen sie auf der Seite des Kontos im Abschnitt **Eigene Rollen**.
**Rolle vergeben** und **Entziehen** wirken sofort, wenn nötig nach der
[Bestätigung, dass Sie es sind](verwaltung.md#bitte-bestätigen-sie-dass-sie-es-sind).

## Zugang wiederherstellen

Hat jemand sein Handy verloren oder den zweiten Faktor nicht mehr, setzen Sie ihn zurück:

1. Vergewissern Sie sich, dass wirklich die richtige Person fragt, am besten im Gespräch oder am Telefon.
2. Wählen Sie beim Konto **Bearbeiten**, dann **Zweiten Faktor zurücksetzen** und **Bestätigen**.
3. Das Cockpit zeigt Ihnen einen Link. **Er erscheint nur dieses eine Mal.** Übergeben Sie ihn der Person persönlich.
4. Sie legt damit innerhalb von 3 Stunden ein neues Passwort und einen neuen zweiten Faktor fest.

Bis dahin kommt die Person nicht ins Cockpit, denn auch ihr altes Passwort gilt nicht mehr. Ist der Link abgelaufen, setzen Sie den
zweiten Faktor noch einmal zurück.

Solange das Konto gesperrt ist, bekommt es keine Sicherheitsmails, keine Mails zu Meldungen oder Nachrichten und keinen Push. Eine
Ausnahme gibt es: die E-Mail, dass der zweite Faktor zurückgesetzt wurde. Push muss die Person danach auf jedem Gerät
[neu einschalten](../benutzer/mein-konto.md#hinweise-auf-handy-oder-rechner).

## Ein Konto entfernen

1. Wählen Sie beim Konto **Bearbeiten** und ganz unten **Konto entfernen**.
2. Liegt Ihre Anmeldung länger als 15 Minuten zurück, [bestätigen Sie zuerst, dass Sie es sind](verwaltung.md#bitte-bestätigen-sie-dass-sie-es-sind).
3. Lesen Sie die Seite „Bitte bestätigen“ und wählen Sie **Bestätigen**.

Die Person wird sofort abgemeldet und kann sich nicht mehr anmelden. Auf ihren Geräten erscheint auch kein Push mehr. Rückgängig
machen lässt sich das nicht. Sie können dieselbe Adresse aber neu einladen, dann entsteht ein neues Konto. Was die Person früher
getan hat, bleibt [nachvollziehbar](nie-loeschen.md).

Mit dem Konto verfällt, was die Person angestoßen hat: ihre offenen Einladungen, die Links zur Wiederherstellung, die sie für andere
ausgestellt hat, und noch offene Änderungen einer E-Mail-Adresse, die sie beantragt hat.

## Wenn ein Betriebs-Admin den Betrieb verlässt

**Entfernen Sie das Konto sofort,** so [wie oben](#ein-konto-entfernen). Bis dahin bleibt die Person angemeldet und darf alles. Ihr
Betreuer kann das auch für Sie tun. Alle übrigen Betriebs-Admins mit Zugang bekommen die Sicherheitsmail **Betriebs-Admin
entfernt**. Die entfernte Person bekommt keine.

Setzen Sie den Zugang nicht nur zurück. Ein gesperrtes Konto besteht weiter, und was die Person angestoßen hat, gilt dann noch.

### Was Sie danach prüfen

Was die Person schon fertig angelegt hat, gilt weiter:

1. **Neue Konten:** Sehen Sie unter **Verwaltung → Benutzer** nach, ob Ihnen jedes Konto bekannt ist.
   [Entfernen Sie](#ein-konto-entfernen) fremde Konten, auch fremde Betriebs-Admins.
2. **Offene Einladungen:** Die Einladungen der entfernten Person sind verfallen. Kennen Sie eine der übrigen nicht,
   [ziehen Sie sie zurück](einladungen.md#eine-einladung-zurückziehen). Eine fremde Einladung als Betriebs-Admin kann auch der Betreuer
   zurückziehen.
3. **Mitarbeiter ohne Zugang:** Steht jemand auf **wird wiederhergestellt**, oder kommt jemand plötzlich nicht mehr hinein?
   [Setzen Sie den zweiten Faktor zurück](#zugang-wiederherstellen) und geben Sie den neuen Link persönlich weiter. Ein Link, den die
   entfernte Person ausgestellt hat, gilt nicht mehr.
4. **Token der Agenten:** Wer ein Token kopiert hat, kommt damit weiter an die Daten des Moduls. Kannte die Person eines, wählen Sie unter
   **Verwaltung → Module → Einrichten** beim alten **Widerrufen** und
   [erzeugen Sie ein neues](module.md#agenten-anbinden). Token, die am Server angelegt wurden, prüft Ihr Betreuer.
5. **Kanäle:** Sehen Sie unter **Verwaltung → Kanäle** nach, ob Meldungen an ein privates Postfach oder einen privaten Chat der Person
   gehen, und [entfernen Sie](kanaele.md) solche Kanäle.

### Wenn es der einzige Betriebs-Admin war

Geht die Person im Guten, lädt sie vorher noch ihre Nachfolge [als Betriebs-Admin ein](einladungen.md#einen-betriebs-admin-einladen).
Die neue Person entfernt danach das alte Konto.

Ist die Person schon weg, sperrt der Betreuer das alte Konto am Server und lädt dort eine neue Person ein. Entfernen lässt sich das
alte Konto erst, wenn die neue ihren zweiten Faktor eingerichtet hat. Bis dahin bleibt es gesperrt. Die Schritte stehen unter
[Wenn der einzige Betriebs-Admin gegangen ist](../betreuer/betriebs-admins.md#wenn-der-einzige-betriebs-admin-gegangen-ist).

## Wenn etwas nicht klappt

**„Bitte bestätigen Sie, dass Sie es sind“**
Ihre Anmeldung liegt länger als 15 Minuten zurück. [Bestätigen Sie sich](verwaltung.md#bitte-bestätigen-sie-dass-sie-es-sind), danach geht es mit Ihren Eingaben weiter.

**„Die Bestätigung ist abgelaufen oder ungültig. Es wurde nichts geändert; bitte noch einmal von vorn.“**
Zwischen Änderung und Bestätigung lagen mehr als 10 Minuten. Wiederholen Sie die Änderung.

**„Für diese Adresse gibt es bereits ein Konto.“** oder **„An diese Adresse ist eine Einladung offen.“**
Jede E-Mail-Adresse gehört zu höchstens einem Konto. Wählen Sie eine andere.

**„E-Mail-Adresse ändern“ fehlt.**
Für Ihr Cockpit ist kein E-Mail-Versand eingerichtet. Wenden Sie sich an Ihren Betreuer.
