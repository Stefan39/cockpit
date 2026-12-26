# Mitarbeiter einladen

[Zurück zum Handbuch](../README.md)

Ein Konto im Cockpit entsteht nur durch eine Einladung. Sie geben die E-Mail-Adresse ein, die Person legt ihr Passwort selbst fest.

## Eine Einladung verschicken

1. Öffnen Sie **Verwaltung → Einladen**. Die Seite heißt „Nutzer einladen“.
2. Geben Sie die **E-Mail-Adresse** ein.
3. Wählen Sie die **Rolle**. Für die meisten ist **Mitarbeiter** richtig.
4. Wählen Sie **Einladung verschicken**.

**Die Einladung gilt nur 3 Stunden.** Sagen Sie der Person am besten vorher Bescheid.

**Prüfen Sie die Adresse vor dem Absenden.** Zurückziehen können Sie eine Einladung nicht.

## Einen Betriebs-Admin einladen

Mit der Rolle **Betriebs-Admin** darf die Person alles, was Sie auch dürfen. Überlegen Sie sich das gut, denn das Cockpit kann das
Konto eines Betriebs-Admins bisher [weder ändern noch entfernen](benutzer.md#wenn-ein-betriebs-admin-den-betrieb-verlässt).

Alle Betriebs-Admins bekommen eine E-Mail, wenn jemand als Betriebs-Admin eingeladen wird und wenn die Person die Einladung annimmt.

## Was die eingeladene Person tut

1. Sie öffnet den Link in der E-Mail „Ihr Zugang zum Cockpit“.
2. Sie trägt ihren Namen ein und legt ein Passwort fest.
3. Sie richtet den zweiten Faktor ein, also einen Passkey oder eine App für Anmeldecodes. Vorher kommt sie nicht ins Cockpit.

Für den zweiten Faktor hat sie 72 Stunden Zeit. Danach verfällt das Konto, und Sie laden sie neu ein. Die einzelnen Schritte
stehen im Handbuch für Benutzer unter [Anmelden](../benutzer/anmelden.md).

Ob die Einladung noch offen ist, sehen Sie unter [Benutzer](benutzer.md) im Abschnitt **Offene Einladungen**.

## Noch einmal einladen

Ist die Einladung abgelaufen oder verloren gegangen, verschicken Sie einfach eine neue an dieselbe Adresse. Der alte Link gilt dann
nicht mehr.

## Wenn etwas nicht klappt

**Die Einladung ging an die falsche Adresse.**
Nach 3 Stunden gilt der Link nicht mehr. Sehen Sie bis dahin unter **Benutzer** nach, ob jemand ihn benutzt hat. Ein Konto als
Mitarbeiter [entfernen Sie](benutzer.md#ein-konto-entfernen) dann.

Bei einer Einladung als Betriebs-Admin warten Sie nicht ab, sondern rufen Sie sofort Ihren Betreuer an:

- **Noch nicht angenommen:** Er kann die Einladung am Server ungültig machen.
- **Schon angenommen:** Er muss den Zugang **am Server** zurücksetzen, nicht mit dem Knopf **Zugang wiederherstellen**. Der Knopf
  schickt den neuen Link sonst an die fremde Adresse. Prüfen Sie danach, [was das Konto angelegt hat](benutzer.md#was-sie-danach-prüfen).

**„Für diese Adresse gibt es bereits einen Zugang.“**
Die Person hat schon ein Konto. Kommt sie nicht hinein, hilft [Zweiten Faktor zurücksetzen](benutzer.md#zugang-wiederherstellen).

**„Bitte eine gültige E-Mail-Adresse angeben.“**
Prüfen Sie die Adresse auf Tippfehler.

**„Die Einladung konnte nicht verschickt werden.“**
Der E-Mail-Versand ist gestört. Versuchen Sie es später noch einmal und geben Sie sonst Ihrem Betreuer Bescheid.

**Die E-Mail kommt nicht an.**
Bitten Sie die Person, im Spam-Ordner nachzusehen. Prüfen Sie unter **Benutzer**, ob die Adresse stimmt.

**Hinter „Einladen“ erscheint nur eine Zeile englischer Text mit „Not Found“.**
Für Ihr Cockpit ist noch kein E-Mail-Versand eingerichtet. Wenden Sie sich an Ihren Betreuer.
