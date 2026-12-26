# Benutzer verwalten

[Zurück zum Handbuch](../README.md)

Unter **Verwaltung → Benutzer** sehen Sie, wer Zugang zu Ihrem Cockpit hat, auch die Personen der Betreuung. Von hier aus ändern
Sie Namen und Adressen, vergeben eigene Rollen, helfen bei einem verlorenen zweiten Faktor und entfernen Konten.

![Die Seite Benutzer: je Konto eine Karte mit Rolle, zweitem Faktor, Stand und letzter Anmeldung](../bilder/admin-benutzer-desktop.png)

## Was auf der Karte steht

| Stand | Bedeutung |
| --- | --- |
| **aktiv** | Die Person kann sich anmelden. |
| **Einrichtung offen** | Der zweite Faktor fehlt noch. Daneben steht, wann das Konto sonst verfällt. |
| **wird wiederhergestellt** | Der zweite Faktor wurde zurückgesetzt und noch nicht neu eingerichtet. |

Außerdem sehen Sie die Rolle, die Art des zweiten Faktors und wann sich die Person zuletzt angemeldet hat. Unter **Offene
Einladungen** steht, wer noch nicht angenommen hat und wie lange der Link gilt. Mit **Jemanden einladen** verschicken Sie eine
[neue Einladung](einladungen.md).

## Wen Sie bearbeiten können

Den Knopf **Bearbeiten** gibt es nur bei Mitarbeitern:

- **Ihr eigenes Konto:** Passwort und zweiten Faktor ändern Sie unter [Mein Konto](../benutzer/mein-konto.md). Name und E-Mail-Adresse
  eines Betriebs-Admins lassen sich bisher nicht ändern, auch nicht dort.
- **Andere Betriebs-Admins** können Sie nicht ändern. Hat einer seinen zweiten Faktor verloren, hilft Ihr Betreuer.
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

## Ein Konto entfernen

1. Wählen Sie beim Konto **Bearbeiten** und ganz unten **Konto entfernen**.
2. Lesen Sie die Seite „Bitte bestätigen“ und wählen Sie **Bestätigen**.

Die Person wird sofort abgemeldet und kann sich nicht mehr anmelden. Rückgängig machen lässt sich das nicht. Sie können dieselbe
Adresse aber neu einladen, dann entsteht ein neues Konto. Was die Person früher getan hat, bleibt
[nachvollziehbar](nie-loeschen.md).

## Wenn ein Betriebs-Admin den Betrieb verlässt

**Bitten Sie sofort Ihren Betreuer, den Zugang zurückzusetzen.** Bis dahin bleibt die Person angemeldet und darf alles. Danach ist sie
überall abgemeldet, und ihr Passwort und ihr zweiter Faktor gelten nicht mehr. Entfernen kann das Konto bisher niemand. Es bleibt in
der Liste stehen und bekommt weiter die [Sicherheitsmails an alle Betriebs-Admins](protokoll.md#welche-sicherheitsmails-sie-bekommen).
Kann die Person ihr Postfach noch lesen, liest sie also mit.

### Welchen Weg der Betreuer nimmt

Sagen Sie ihm, ob die Person ihr E-Mail-Postfach noch lesen kann. Gemeint ist die Adresse, mit der sie sich anmeldet.

| Postfach der Person | Was der Betreuer tut |
| --- | --- |
| **Noch lesbar oder unklar,** etwa bei einer privaten Adresse oder einer Weiterleitung | Er setzt den Zugang **am Server** zurück. Dabei geht keine E-Mail hinaus. |
| **Sicher gesperrt** | Er kann den Knopf **Zugang wiederherstellen** nehmen. Das Cockpit schickt dann einen Link an dieses Postfach. |

**Nehmen Sie im Zweifel den Weg über den Server.** Mit dem Link aus der E-Mail könnte sich die Person sonst selbst wieder Zugang
verschaffen. Die Schritte für den Betreuer stehen unter
[Wenn ein Betriebs-Admin geht](../betreuer/betriebs-admins.md#wenn-ein-betriebs-admin-geht).

Meldet der Knopf, dass sich die E-Mail nicht verschicken ließ, ist der Zugang trotzdem gesperrt.

### Was Sie danach prüfen

Das Zurücksetzen sperrt nur dieses eine Konto. Was die Person vorher angelegt hat, gilt weiter:

1. **Offene Einladungen:** Sehen Sie unter **Verwaltung → Benutzer** nach, wen die Person eingeladen hat. Kennen Sie eine Adresse nicht,
   bitten Sie den Betreuer, diese Einladung am Server ungültig zu machen.
2. **Neue Konten:** Prüfen Sie dort auch, ob Ihnen jedes Konto bekannt ist. Einen fremden Mitarbeiter
   [entfernen Sie](#ein-konto-entfernen). Einen fremden Betriebs-Admin muss der Betreuer sofort am Server zurücksetzen.
3. **Mitarbeiter ohne Zugang:** Steht jemand auf **wird wiederhergestellt**, oder kommt jemand plötzlich nicht mehr hinein? Dann hat die
   Person vielleicht noch dessen Link. [Setzen Sie den zweiten Faktor noch einmal zurück](#zugang-wiederherstellen). Der alte Link gilt
   danach nicht mehr. Den neuen geben Sie dem Mitarbeiter persönlich.
4. **Token der Agenten:** Wer ein Token kopiert hat, kommt damit weiter an die Daten des Moduls. Kannte die Person eines, wählen Sie unter
   **Verwaltung → Module → Einrichten** beim alten **Widerrufen** und
   [erzeugen Sie ein neues](module.md#agenten-anbinden). Token, die am Server angelegt wurden, prüft Ihr Betreuer.
5. **Kanäle:** Sehen Sie unter **Verwaltung → Kanäle** nach, ob Meldungen an ein privates Postfach oder einen privaten Chat der Person
   gehen, und [entfernen Sie](kanaele.md) solche Kanäle.
6. **Nach 3 Stunden:** Sehen Sie die Konten noch einmal durch. So lange kann jemand eine offene Einladung annehmen.

### Wenn es der einzige Betriebs-Admin war

Geht die Person im Guten, lädt sie vorher noch ihre Nachfolge [als Betriebs-Admin ein](einladungen.md#einen-betriebs-admin-einladen).
Ist sie schon weg, kann der Betreuer am Server einen neuen Betriebs-Admin einladen. Dieser übernimmt dann die Prüfung oben.

## Wenn etwas nicht klappt

**„Bitte bestätigen Sie, dass Sie es sind“**
Ihre Anmeldung liegt länger als 15 Minuten zurück. [Bestätigen Sie sich](verwaltung.md#bitte-bestätigen-sie-dass-sie-es-sind), danach geht es mit Ihren Eingaben weiter.

**„Die Bestätigung ist abgelaufen oder ungültig. Es wurde nichts geändert; bitte noch einmal von vorn.“**
Zwischen Änderung und Bestätigung lagen mehr als 10 Minuten. Wiederholen Sie die Änderung.

**„Für diese Adresse gibt es bereits ein Konto.“** oder **„An diese Adresse ist eine Einladung offen.“**
Jede E-Mail-Adresse gehört zu höchstens einem Konto. Wählen Sie eine andere.

**„E-Mail-Adresse ändern“ fehlt.**
Für Ihr Cockpit ist kein E-Mail-Versand eingerichtet. Wenden Sie sich an Ihren Betreuer.
