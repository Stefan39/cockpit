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

- **Ihr eigenes Konto** ändern Sie unter [Mein Konto](../benutzer/mein-konto.md).
- **Andere Betriebs-Admins** können Sie nicht ändern. Hat einer seinen zweiten Faktor verloren, hilft Ihr Betreuer.
- **Personen der Betreuung** verwalten Sie unter [Was der Betreuer sehen darf](betreuer-zugriff.md).

Aus einem Mitarbeiter lässt sich kein Betriebs-Admin machen. Soll jemand mehr dürfen, geben Sie ihm eine
[eigene Rolle](rollen.md).

## Name oder E-Mail-Adresse ändern

1. Wählen Sie beim Konto **Bearbeiten**.
2. Tragen Sie den neuen Namen oder die neue Adresse ein und wählen Sie **Name ändern** oder **E-Mail-Adresse ändern**.
3. Prüfen Sie die Angaben auf der Seite „Bitte bestätigen“ und wählen Sie **Bestätigen**.

Der Name gilt sofort. Eine neue E-Mail-Adresse gilt erst, wenn die Person den Link öffnet, den das Cockpit an die neue Adresse
schickt. Dafür hat sie 24 Stunden. Bis dahin meldet sie sich mit der alten Adresse an, an die ebenfalls ein Hinweis geht.

## Eine eigene Rolle vergeben

Haben Sie unter [Rollen](rollen.md) eigene Rollen angelegt, stehen sie auf der Seite des Kontos im Abschnitt **Eigene Rollen**.
**Rolle vergeben** und **Entziehen** wirken sofort.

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

Das Konto eines Betriebs-Admins kann das Cockpit bisher nicht entfernen, weder für Sie noch für den Betreuer. Der Betreuer kann aber
den Zugang zurücksetzen. Danach gelten Passwort und zweiter Faktor nicht mehr, und die Person ist überall abgemeldet.

1. Ist die Person der einzige Betriebs-Admin, muss sie vorher noch ihre Nachfolge [einladen](einladungen.md#einen-betriebs-admin-einladen).
2. Sorgen Sie dafür, dass die Person ihr E-Mail-Postfach nicht mehr lesen kann. Dorthin schickt das Cockpit gleich einen Link, mit dem
   sich der Zugang neu einrichten lässt.
3. Bitten Sie dann Ihren Betreuer, den **Zugang wiederherzustellen**. So heißt der Knopf bei ihm.
4. Lassen Sie den Link ungenutzt. Er verfällt nach 3 Stunden.

Hat die Person eine private Adresse benutzt, sprechen Sie zuerst mit Ihrem Betreuer. Sie könnte sich mit dem Link sonst selbst wieder
Zugang verschaffen. Das Konto bleibt in jedem Fall in der Liste stehen.

## Wenn etwas nicht klappt

**„Bitte neu anmelden“**
Zum Bearbeiten darf Ihre Anmeldung höchstens 15 Minuten alt sein. Wählen Sie **Abmelden und neu anmelden** und beginnen Sie noch
einmal.

**„Die Bestätigung ist abgelaufen oder ungültig. Es wurde nichts geändert; bitte noch einmal von vorn.“**
Zwischen Änderung und Bestätigung lagen mehr als 10 Minuten. Wiederholen Sie die Änderung.

**„Für diese Adresse gibt es bereits ein Konto.“** oder **„An diese Adresse ist eine Einladung offen.“**
Jede E-Mail-Adresse gehört zu höchstens einem Konto. Wählen Sie eine andere.

**„E-Mail-Adresse ändern“ fehlt.**
Für Ihr Cockpit ist kein E-Mail-Versand eingerichtet. Wenden Sie sich an Ihren Betreuer.
