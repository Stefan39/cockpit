# Mitarbeiter einladen

[Zurück zum Handbuch](../README.md)

Ein Konto im Cockpit entsteht nur durch eine Einladung. Sie geben die E-Mail-Adresse ein, die Person legt ihr Passwort selbst fest.

## Eine Einladung verschicken

1. Öffnen Sie **Verwaltung → Einladen**. Die Seite heißt „Nutzer einladen“.
2. Geben Sie die **E-Mail-Adresse** ein.
3. Wählen Sie die **Rolle**. Für die meisten ist **Mitarbeiter** richtig.
4. Wählen Sie **Einladung verschicken**.

Auch ein Mitarbeiter kann einladen, wenn eine [eigene Rolle](rollen.md#eine-eigene-rolle-anlegen) das Recht **Mitarbeiter einladen**
enthält. Er lädt nur Mitarbeiter ein, nie Betriebs-Admins.

**Die Einladung gilt nur 3 Stunden.** Sagen Sie der Person am besten vorher Bescheid.

**Prüfen Sie die Adresse vor dem Absenden.** Haben Sie sich vertippt, [ziehen Sie die Einladung zurück](#eine-einladung-zurückziehen).

## Einen Betriebs-Admin einladen

Mit der Rolle **Betriebs-Admin** darf die Person alles, was Sie auch dürfen. Sie kann auch Ihr Konto
[entfernen](benutzer.md#ein-konto-entfernen). Überlegen Sie sich das gut.

Alle Betriebs-Admins bekommen eine E-Mail, wenn jemand als Betriebs-Admin eingeladen wird und wenn die Person die Einladung annimmt.

## Was die eingeladene Person tut

1. Sie öffnet den Link in der E-Mail „Ihr Zugang zum Cockpit“.
2. Sie trägt ihren Namen ein und legt ein Passwort fest.
3. Sie richtet den zweiten Faktor ein, also einen Passkey oder eine App für Anmeldecodes. Vorher kommt sie nicht ins Cockpit.

Für den zweiten Faktor hat sie 72 Stunden Zeit. Danach verfällt das Konto, und Sie laden sie neu ein. Die einzelnen Schritte
stehen im Handbuch für Benutzer unter [Anmelden](../benutzer/anmelden.md).

Ob die Einladung noch offen ist, sehen Sie unter [Benutzer](benutzer.md) im Abschnitt **Offene Einladungen**.

## Eine Einladung zurückziehen

1. Öffnen Sie **Verwaltung → Benutzer**.
2. Wählen Sie im Abschnitt **Offene Einladungen** bei der Einladung **Zurückziehen**.

Das Cockpit fragt nicht nach. Die Seite meldet „Die Einladung ist zurückgezogen.“, und der Link gilt sofort nicht mehr. Steht dort
„Diese Einladung ist nicht mehr offen.“, wurde sie inzwischen angenommen oder zurückgezogen, oder sie ist abgelaufen. Sehen Sie dann
bei den Konten nach.

Wer nur das Recht **Mitarbeiter einladen** hat und die Seite **Benutzer** nicht sieht, kann seine Einladung nicht selbst
zurückziehen. Das macht ein Betriebs-Admin. Sonst verfällt die Einladung nach 3 Stunden.

Zurückziehen kann eine Einladung, wer sie auch aussprechen darf. Ihr Betreuer kann außerdem jede offene Einladung an einen
Betriebs-Admin zurückziehen. Verlässt die Person, die eingeladen hat, den Betrieb und wird ihr
Konto entfernt, verfallen ihre offenen Einladungen von selbst.

## Noch einmal einladen

Ist die Einladung abgelaufen oder verloren gegangen, verschicken Sie einfach eine neue an dieselbe Adresse. Der alte Link gilt dann
nicht mehr.

## Wenn etwas nicht klappt

**Die Einladung ging an die falsche Adresse.**
[Ziehen Sie sie zurück](#eine-einladung-zurückziehen). Ist sie schon angenommen, [entfernen Sie das Konto](benutzer.md#ein-konto-entfernen).
Bei einem Betriebs-Admin warten Sie damit keinen Augenblick, denn er kann auch Sie entfernen. Prüfen Sie danach,
[was das Konto angelegt hat](benutzer.md#was-sie-danach-prüfen).

**„Für diese Adresse gibt es bereits einen Zugang.“**
Die Person hat schon ein Konto. Kommt sie nicht hinein, hilft [Zweiten Faktor zurücksetzen](benutzer.md#zugang-wiederherstellen).

**„Bitte eine gültige E-Mail-Adresse angeben.“**
Prüfen Sie die Adresse auf Tippfehler.

**„Die Einladung konnte nicht verschickt werden.“**
Der E-Mail-Versand ist gestört. Versuchen Sie es später noch einmal und geben Sie sonst Ihrem Betreuer Bescheid.

**Die E-Mail kommt nicht an.**
Bitten Sie die Person, im Spam-Ordner nachzusehen. Prüfen Sie unter **Benutzer**, ob die Adresse stimmt.

**Statt „Einladen“ steht dort: „Einladen geht erst, wenn der E-Mail-Versand eingerichtet ist. …“**
Ohne E-Mail-Versand kann das Cockpit keine Einladung verschicken. Wenden Sie sich an Ihren Betreuer.
