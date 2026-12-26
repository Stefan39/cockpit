# Anmelden

[Zurück zum Handbuch](../README.md)

Das Cockpit ist doppelt geschützt. Zu Ihrem Passwort kommt immer ein zweiter Nachweis, dass wirklich Sie es sind. Selbst wer
Ihr Passwort kennt, kommt damit nicht hinein.

Für den zweiten Nachweis haben Sie zwei Möglichkeiten:

- **Passkey (empfohlen):** Sie bestätigen mit Fingerabdruck, Gesicht oder der PIN Ihres Geräts. Damit können Sie sich später auch
  ganz ohne Passwort anmelden.
- **Authenticator-App:** Eine App wie 1Password oder Google Authenticator zeigt Ihnen einen sechsstelligen Code, den Sie eintippen.

## Zum ersten Mal anmelden

Sie bekommen eine E-Mail mit einem persönlichen Link. Er gilt drei Stunden und nur einmal.

1. Öffnen Sie den Link auf dem Gerät, mit dem Sie künftig arbeiten.
2. Tragen Sie Ihren Namen ein und denken Sie sich ein Passwort mit mindestens 12 Zeichen aus. Wählen Sie **Zugang anlegen**.
3. Richten Sie gleich danach den zweiten Nachweis ein, wie in den nächsten beiden Abschnitten beschrieben.

Schieben Sie den dritten Schritt nicht auf: Ohne zweiten Nachweis können Sie nicht arbeiten, und nach drei Tagen wird der
angefangene Zugang wieder entfernt.

### Mit einem Passkey

1. Geben Sie unter **Passkey (empfohlen)** Ihr Passwort ein. Wenn Sie mögen, geben Sie dem Gerät einen Namen, etwa „Handy“.
2. Wählen Sie **Passkey einrichten** und bestätigen Sie mit Fingerabdruck, Gesicht oder PIN.
3. Das Cockpit zeigt Ihnen zehn **Ersatzcodes**. Bewahren Sie sie sicher auf, sie werden nur dieses eine Mal angezeigt.
4. Wählen Sie **Weiter zum Cockpit**.

### Mit einer Authenticator-App

1. Geben Sie unter **Authenticator-App (TOTP)** Ihr Passwort ein und wählen Sie **Weiter**.
2. Scannen Sie den QR-Code mit der App. Läuft die App auf demselben Gerät, kopieren Sie stattdessen den
   **Einrichtungsschlüssel** und fügen ihn in der App ein.
3. Auf derselben Seite stehen zehn **Ersatzcodes**. Bewahren Sie sie sicher auf, sie werden nur dieses eine Mal angezeigt.
4. Tippen Sie den Code aus der App ein und wählen Sie **Einrichtung abschließen**.

## Jeden Tag anmelden

**Mit Passkey:** Wählen Sie auf der Anmeldeseite **Mit Passkey anmelden** und bestätigen Sie auf dem Gerät. Mehr ist nicht nötig.
Viele Browser bieten den Passkey schon an, wenn Sie in das Feld für die E-Mail-Adresse tippen.

**Mit Passwort:**

1. Geben Sie E-Mail-Adresse und Passwort ein und wählen Sie **Weiter**.
2. Bestätigen Sie mit dem Passkey, oder tippen Sie den Code aus der Authenticator-App ein und wählen Sie **Anmelden**.

## Wozu die Ersatzcodes da sind

Ein Ersatzcode hilft, wenn Ihr Handy gerade nicht da oder kaputt ist. Melden Sie sich mit E-Mail-Adresse und Passwort an und tippen
Sie beim zweiten Schritt einen Ersatzcode in das Feld **Code**. Jeder Ersatzcode funktioniert einmal.

Bewahren Sie die Codes nicht nur auf dem Handy auf, sonst fehlen sie genau dann, wenn Sie sie brauchen. Ein Passwortmanager oder ein
Ausdruck an einem sicheren Ort ist besser. Neue Codes erzeugen Sie unter [Mein Konto](mein-konto.md).

## Wenn etwas nicht klappt

**„E-Mail-Adresse oder Passwort stimmen nicht.“** oder **„Der Code stimmt nicht.“**
Prüfen Sie die Eingabe. Nach fünf falschen Versuchen ist die Anmeldung 15 Minuten lang gesperrt. Das Cockpit sagt das aus
Sicherheitsgründen nicht dazu: Es zeigt dieselbe Meldung, auch wenn die Eingabe inzwischen stimmt. Warten Sie dann eine
Viertelstunde. Lehnt das Cockpit jeden Code der App ab, geht meist die Uhr Ihres Handys falsch. Stellen Sie sie auf automatisch.

**„Die Anmeldung mit dem Passkey ist nicht gelungen.“**
Versuchen Sie es noch einmal oder melden Sie sich mit E-Mail-Adresse und Passwort an.

**Der Knopf „Mit Passkey anmelden“ fehlt.**
Ihr Browser kann keine Passkeys, oder dieser Weg ist in Ihrem Cockpit abgeschaltet. Melden Sie sich mit E-Mail-Adresse und Passwort an.

**Ihr Passkey ist auf einem anderen Gerät.**
Melden Sie sich mit Passwort und Ersatzcode an und legen Sie unter [Mein Konto](mein-konto.md) einen Passkey für dieses Gerät an.

**Der Link aus der Einladung funktioniert nicht mehr.**
Er ist abgelaufen oder wurde schon benutzt. Bitten Sie die Person, die Sie eingeladen hat, um eine neue Einladung.

**Sie haben Ihr Passwort vergessen.**
Sind Sie auf einem Gerät noch angemeldet, vergeben Sie dort unter [Mein Konto](mein-konto.md) ein neues. Haben Sie einen Passkey,
melden Sie sich damit an und tun dasselbe.

**Sie kommen auf keinem Weg mehr hinein.**
Ihr Betriebs-Admin kann Ihren Zugang zurücksetzen. Sie bekommen dann einen Link, der drei Stunden gilt. Damit legen Sie ein neues
Passwort und einen neuen zweiten Nachweis fest. Sind Sie selbst der Betriebs-Admin, wenden Sie sich an Ihren Betreuer.
