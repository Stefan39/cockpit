# Die Verwaltung im Überblick

[Zurück zum Handbuch](../README.md)

Unter **Verwaltung** stellen Sie alles ein, was für den ganzen Betrieb gilt. Der Eintrag steht links unten im Menü, über „Mein
Konto“. Ihre Mitarbeiter sehen ihn nicht, solange Sie ihnen keine Rechte dafür geben.

![Die Seite Verwaltung mit den Bereichen „System“ und „Betrieb und Daten“](../bilder/verwaltung-start-desktop.png)

## Was Sie wo finden

| Unter „System“ | Wofür |
| --- | --- |
| **Erscheinungsbild** | [Logo, helle oder dunkle Darstellung](erscheinungsbild.md) |
| **Navigation** | [Gruppen im Menü benennen und ordnen](navigation.md) |
| **Dashboards** | [die Startseite je Rolle festlegen](dashboards.md) |
| **Kanäle** | [Meldungen an ein Postfach, Slack oder Telegram schicken](kanaele.md) |
| **Rollen** | [Rechte bündeln und das Cockpit mit den Augen anderer sehen](rollen.md) |
| **Module** | [Module hinzufügen und einrichten](module.md) |
| **Updates** | [sehen, ob alles aktuell ist](updates.md) |

| Unter „Betrieb und Daten“ | Wofür |
| --- | --- |
| **Benutzer** | [Konten ansehen und bearbeiten](benutzer.md) |
| **Einladen** | [neue Personen einladen](einladungen.md) |
| **Betreuung** | [bestimmen, was der Betreuer sieht](betreuer-zugriff.md), und eine [Vertretung](vertretung.md) einsetzen |

Auf manchen Seiten steht oben rechts **Ansicht: Betriebs-Admin**. Das nennt nur Ihre Rolle.

## Womit Sie anfangen

Ist Ihr Cockpit neu, empfiehlt sich diese Reihenfolge:

1. Laden Sie eine zweite Person als **Betriebs-Admin** ein, der Sie voll vertrauen. Dann ist immer jemand da, der verwalten kann.
   Lesen Sie vorher, [was dabei zu beachten ist](einladungen.md#einen-betriebs-admin-einladen).
2. Laden Sie Ihre Mitarbeiter ein.
3. Sehen Sie sich das Cockpit unter **Rollen** mit **Ansehen als** aus Sicht eines Mitarbeiters an. So merken Sie, ob etwas fehlt.
4. Laden Sie unter **Erscheinungsbild** Ihr Logo hoch.
5. Sobald Module installiert sind, legen Sie unter **Betreuung** fest, was Ihr Betreuer davon sehen darf. Bis dahin ist alles gesperrt.

## Bitte bestätigen Sie, dass Sie es sind

Bei heiklen Aktionen prüft das Cockpit, ob wirklich Sie am Gerät sitzen. Das betrifft:

- ein [Konto bearbeiten oder entfernen](benutzer.md) und [eigene Rollen](rollen.md) vergeben oder entziehen,
- ein [Modul installieren oder aktualisieren](module.md), ein Secret setzen oder entfernen und ein Token für einen Agenten erzeugen,
- eine [Vertretung](vertretung.md) einsetzen.

Liegt Ihre Anmeldung länger als 15 Minuten zurück, zeigt das Cockpit zuerst die Seite „Bitte bestätigen Sie, dass Sie es sind“. Bis
dahin ist nichts geschehen.

1. Wählen Sie **Mit Passkey bestätigen**. Oder tippen Sie den Code aus der Authenticator-App oder einen Ersatzcode ein und wählen Sie
   **Mit Code bestätigen**.
2. Die Aktion läuft mit Ihren Eingaben weiter und zeigt ihr Ergebnis. Sie müssen nichts neu eintippen.

Die Bestätigung gilt 10 Minuten in dieser Sitzung, für alle diese Aktionen und unter **Mein Konto** →
**Anmeldung & Sicherheit**. **Abbrechen** führt zurück zur Ausgangsseite. Dort stehen die gespeicherten Werte.

## Wenn etwas nicht klappt

**Ein Eintrag fehlt.**
Ihnen fehlt das Recht dafür. Haben Sie das Recht über eine eigene Rolle bekommen, fragen Sie den Betriebs-Admin, der sie vergeben hat.

**„Die Bestätigung ist nicht gelungen.“**
Prüfen Sie den Code und versuchen Sie es noch einmal. Nach fünf falschen Codes ist die Bestätigung 15 Minuten gesperrt. Die Sperre gilt
auch für den Code beim Anmelden.

**„Die Bestätigung ist abgelaufen, diese Anfrage hat nichts ausgeführt. …“**
Die Seite war länger als 10 Minuten offen, oder das Cockpit ist inzwischen neu gestartet. Sehen Sie nach, ob die Aktion schon erledigt
ist. Wenn nicht, beginnen Sie noch einmal.

**„Dieses Formular wurde schon verarbeitet und lief kein zweites Mal. …“**
Sie haben die Ergebnisseite neu geladen oder das Formular ein zweites Mal abgeschickt. Auf der Seite, von der Sie kamen, sehen Sie, ob
die Aktion geklappt hat. Ein neues Token zeigt das Cockpit dabei nicht noch einmal. Haben Sie es nicht notiert, widerrufen Sie es und
erzeugen Sie ein neues.

**„Es wurde nichts ausgeführt. Bitte bestätigen Sie sich zuerst unter „Anmeldung & Sicherheit“ …“**
Das Cockpit konnte Ihre Eingaben nicht für die Bestätigung mitnehmen, etwa weil sie sehr groß sind. Bestätigen Sie sich dort und
wiederholen Sie die Aktion innerhalb von 10 Minuten.
