# Mein Konto

[Zurück zum Handbuch](../README.md)

Unter **Mein Konto** stellen Sie ein, was nur Sie betrifft: wie Sie sich anmelden, worüber das Cockpit Sie informiert und wie es
aussieht. Sie finden die Seite unten in der Navigation. Name und E-Mail-Adresse von Mitarbeitern ändert der Betriebs-Admin.

![Die Seite „Mein Konto“ mit den Abschnitten „Anmeldung & Sicherheit“, „Benachrichtigungen“, „Meldungen an Sie“ und „Darstellung“](../bilder/benutzer-konto-wege-desktop.png)

## Anmeldung und Sicherheit

Hier verwalten Sie Passkeys, Authenticator-App, Passwort und Ersatzcodes. Was das ist, steht unter [Anmelden](anmelden.md).

Wählen Sie **Verwalten**. Bevor Sie etwas ändern, prüft das Cockpit, ob wirklich Sie am Gerät sitzen. Wählen Sie dann **Mit Passkey
bestätigen**, oder tippen Sie einen Code ein und wählen Sie **Mit Code bestätigen**. Als Code gilt der aus der Authenticator-App oder
ein Ersatzcode. Die Bestätigung gilt zehn Minuten in dieser Sitzung, auch für heikle Aktionen in der Verwaltung, für die
das Cockpit sonst noch einmal fragen würde. Nach jeder Änderung bekommen Sie zur Sicherheit eine E-Mail.

### Einen Passkey für ein weiteres Gerät anlegen

1. Melden Sie sich auf dem neuen Gerät an und öffnen Sie dort **Mein Konto** → **Verwalten**.
2. Wählen Sie **Passkey auf diesem Gerät hinzufügen** und bestätigen Sie, dass Sie es sind.
3. Geben Sie dem Gerät einen Namen, etwa „Handy“, und wählen Sie **Passkey anlegen**.
4. Bestätigen Sie mit Fingerabdruck, Gesicht oder PIN.

### Eine Authenticator-App einrichten

1. Wählen Sie bei **Authenticator-App** den Knopf **Einrichten** und bestätigen Sie, dass Sie es sind.
2. Geben Sie Ihr Passwort ein und wählen Sie **Weiter**.
3. Scannen Sie den QR-Code mit der App. Läuft die App auf demselben Gerät, kopieren Sie stattdessen den **Einrichtungsschlüssel**.
4. Tippen Sie den Code aus der App ein und wählen Sie **Einrichtung abschließen**.

Neue Ersatzcodes gibt es dabei nicht, Ihre bisherigen gelten weiter.

### Das Passwort ändern

1. Wählen Sie **Passwort ändern** und bestätigen Sie, dass Sie es sind. Nach dem alten Passwort fragt das Cockpit nicht.
2. Geben Sie das neue Passwort zweimal ein, mindestens 12 Zeichen, und wählen Sie **Passwort ändern**.

Auf allen anderen Geräten werden Sie dabei abgemeldet.

### Neue Ersatzcodes erzeugen

1. Wählen Sie bei **Ersatzcodes** den Knopf **Neu erzeugen** und bestätigen Sie, dass Sie es sind.
2. Wählen Sie noch einmal **Neu erzeugen**.
3. Bewahren Sie die zehn neuen Codes sicher auf und wählen Sie **Notiert – zurück**.

Die Codes werden nur dieses eine Mal angezeigt. Alle alten gelten ab sofort nicht mehr.

### Einen Passkey oder die Authenticator-App entfernen

1. Wählen Sie bei dem Passkey oder bei **Authenticator-App** den Knopf **Entfernen** und bestätigen Sie, dass Sie es sind.
2. Lesen Sie die Rückfrage und wählen Sie noch einmal **Entfernen**. Damit kann sich niemand mehr anmelden.

**Alle anderen Geräte werden dabei abgemeldet.** Auf dem Gerät, an dem Sie gerade sitzen, bleiben Sie angemeldet, auch wenn Sie genau
den Passkey entfernen, mit dem Sie sich hier angemeldet haben. Beim nächsten Anmelden brauchen Sie dann einen anderen Faktor.

Ihren einzigen zweiten Faktor können Sie nicht entfernen. Richten Sie dann zuerst einen anderen ein.

### Ein Gerät ist weg

1. [Entfernen Sie](#einen-passkey-oder-die-authenticator-app-entfernen) den Passkey dieses Geräts. Lief darauf Ihre
   Authenticator-App, entfernen Sie auch diese. Damit ist das verlorene Gerät abgemeldet.
2. Ändern Sie Ihr Passwort, wie oben beschrieben. Vielleicht ist es auf dem Gerät gespeichert. Hatte das verlorene Gerät weder Passkey
   noch App, meldet erst der Passwortwechsel es ab.
3. Hatte das Gerät Hinweise eingeschaltet, nehmen Sie es unter **Benachrichtigungen** bei **Geräte mit Benachrichtigungen** mit
   **Entfernen** heraus. Das Abmelden allein beendet die Hinweise nicht.

## Hinweise auf Handy oder Rechner

Eine Push-Benachrichtigung ist der kurze Hinweis, der auch erscheint, wenn das Cockpit nicht geöffnet ist. Sie schalten ihn für jedes
Gerät einzeln ein.

1. Öffnen Sie **Mein Konto** auf dem Gerät, das die Hinweise bekommen soll.
2. Wählen Sie unter **Benachrichtigungen** den Knopf **Auf diesem Gerät einschalten** und erlauben Sie es, wenn das Gerät fragt.
3. Prüfen Sie es mit **Test-Push senden**.

Auf iPhone und iPad muss das Cockpit vorher auf dem Home-Bildschirm liegen, siehe [Das Cockpit auf dem Handy](app.md).

Ein Hinweis kommt, sobald im Posteingang etwas Neues ist, höchstens einer pro Minute. Antworten des Assistenten und dringende
Nachrichten kommen sofort. Wer geschrieben hat und worum es geht, steht nie im Hinweis.

Mit **Auf diesem Gerät ausschalten** beenden Sie die Hinweise wieder. Ein Gerät, das Sie nicht mehr haben, nehmen Sie unter **Geräte
mit Benachrichtigungen** mit **Entfernen** heraus.

Wurde Ihr zweiter Faktor zurückgesetzt, sind die Hinweise auf allen Geräten aus. Schalten Sie sie nach der Wiederherstellung neu ein.

## Meldungen an Sie

Hier wählen Sie, bei welchem Ereignis Sie zusätzlich eine E-Mail oder eine Push-Benachrichtigung bekommen. Vor den Ereignissen
eines Moduls steht sein Name, etwa „Zeiterfassung: Neuer Eintrag“.

1. Setzen Sie die Haken unter **Mail an mich** und **Push**.
2. Wählen Sie **Speichern**.

Ein Push kommt nur auf Geräten an, auf denen Sie die Benachrichtigungen eingeschaltet haben.

- **„immer“** heißt: Diese E-Mail dient Ihrer Sicherheit und lässt sich nicht abschalten. „Neue Anmeldung“ meldet, dass sich
  jemand mit Ihrem Zugang angemeldet hat. „Zugangsdaten geändert“ meldet eine Änderung an Passkeys, Authenticator-App,
  Passwort oder Ersatzcodes. Waren Sie das nicht, ändern Sie Ihr Passwort und sagen Sie Ihrem Betriebs-Admin Bescheid.
- **Ein Strich** heißt: Dieser Weg ist gerade nicht möglich.

## Hell oder dunkel

Wählen Sie unter **Darstellung** den Knopf **Dunkle Ansicht** oder **Helle Ansicht**. Ihre Wahl gilt auf allen Ihren Geräten.

- **Wie Gerät** richtet sich nach der Einstellung Ihres Geräts.
- **Wie Standard** nimmt Ihre Wahl zurück. Den Knopf gibt es nur, wenn für das ganze Cockpit Hell oder Dunkel fest eingestellt ist.
  **Wie Gerät** entfällt dann.

Die Knöpfe erscheinen nur, wenn sie gerade etwas ändern würden.

![Mein Konto in der dunklen Ansicht](../bilder/konto-darstellung-dunkel.png)

## Zum gewohnten Start-Dashboard zurück

Haben Sie selbst ein Dashboard als Start gewählt, gibt es den Abschnitt **Start-Dashboard**. **Zurück zum Standard** macht die Wahl
rückgängig. Mehr dazu unter [Dashboard](dashboard.md#mit-einem-anderen-dashboard-starten).

## Wenn etwas nicht klappt

**„Die Bestätigung ist nicht gelungen.“**
Prüfen Sie den Code und versuchen Sie es noch einmal. Nach fünf falschen Codes ist die Bestätigung 15 Minuten gesperrt. Die Sperre gilt
auch für den Code beim Anmelden.

**„Einziger Faktor – lässt sich erst entfernen, wenn ein weiterer eingerichtet ist.“**
Legen Sie zuerst einen zweiten Passkey an oder richten Sie die Authenticator-App ein.

**„Benachrichtigungen sind auf diesem Gerät abgelehnt.“**
Sie haben die Frage des Geräts früher verneint. Erlauben Sie die Benachrichtigungen in den Einstellungen des Browsers oder des Geräts.

**„Dieser Browser kann keine Benachrichtigungen empfangen …“**
Nehmen Sie einen anderen Browser oder aktualisieren Sie das Gerät. Auf iPhone und iPad geht es ab iOS 16.4.

**„Push-Benachrichtigungen sind in diesem Cockpit nicht eingerichtet.“**
Das gilt für Ihr ganzes Cockpit. Fragen Sie Ihren Betriebs-Admin, wenn Sie die Hinweise brauchen.

**Der Test-Push kommt nicht an.**
Schalten Sie die Benachrichtigungen auf dem Gerät aus und wieder ein. Warten Sie vor dem nächsten Test eine halbe Minute.
