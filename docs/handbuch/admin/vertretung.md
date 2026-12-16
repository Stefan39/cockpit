# Vertretung auf Zeit

[Zurück zum Handbuch](../README.md)

Sind Sie im Urlaub oder krank, kann eine Person der Betreuung Sie für kurze Zeit vertreten: Sie bekommt Ihre Rechte als Betriebs-Admin, etwa die Benutzerverwaltung, die eigenen Rollen und die Einladungen. Die Vertretung gilt für **eine** Person und **höchstens 30 Tage**.

![Verwaltung › Betrieb und Daten › Betreuung mit dem Formular für die Vertretung](../bilder/verwaltung-vertretung-desktop.png)

## Was die Vertretung nicht gibt

Die Freigabe der Fachdaten für die Betreuung ([Betreuer-Zugriff](betreuer-zugriff.md)) bleibt allein bei Ihnen. Eine Person, die Sie vertritt, sieht Fachmodule weiterhin nur nach Ihrer Freigabe. Aus demselben Grund erreicht sie die Seite nicht, auf der Vertretungen erteilt und beendet werden: eine Vertretung kann sich weder selbst verlängern noch weitergeben.

Bei Konten gilt die Reichweite des Betriebs-Admins: Die Person bearbeitet Mitarbeiter und lädt Mitarbeiter ein, aber keine Betriebs-Admins, auch nicht Sie.

**Wichtig:** Während einer Vertretung kann die Person Mitarbeiter einladen, und Mitarbeiter sehen die Fachmodule, die für ihre Rolle freigegeben sind. Damit gibt es einen Weg zu Fachdaten, den die Vertretung nicht selbst hat. Deshalb wird **jede** Einladung, jedes Zurücksetzen eines zweiten Faktors und jede beantragte neue E-Mail-Adresse durch die vertretende Person per Sicherheitsmail an alle Betriebs-Admins gemeldet („Aktion der Vertretung des Betriebs-Admins“: wer, was, welches Konto; ohne Link). Die vertretende Person selbst bekommt zu ihren eigenen Aktionen weder Mail noch Push. Eine eigene Rolle, die sie anlegt oder vergibt, enthält höchstens Ihre Rechte als Betriebs-Admin, nie Rechte der Betreuung wie `technik_sehen`. Den Link zur Wiederherstellung sieht die vertretende Person nie: er geht nur per Mail an das Konto selbst, und ohne Mailversand lässt sich der zweite Faktor dort nicht zurücksetzen.

## Erteilen

1. **Verwaltung → Betrieb und Daten → Betreuung**, Abschnitt „Vertretung auf Zeit“.
2. Person wählen (nur Betreuer-Personen mit Zugang, die nicht schon vertreten) und den letzten Tag nennen. Am genannten Tag gilt die Vertretung noch den ganzen Tag; das Feld nennt den spätesten möglichen Tag.
3. **Erteilen.**

Die Person hat die Rechte mit der nächsten Anfrage und sieht in der Kopfzeile „Vertretung bis …“. Sie und alle Betriebs-Admins erhalten eine Sicherheitsmail („Vertretung des Betriebs-Admins erteilt“).

## Ende

- **Von selbst:** Mit Ablauf des Tages. Es gibt keinen Takt; geprüft wird bei jeder Anfrage.
- **Vorzeitig:** Beim Abschnitt auf **Beenden** klicken. Wieder bekommen die Person und alle Betriebs-Admins eine Mail („Vertretung des Betriebs-Admins beendet“).
- **Sperre, Übergabe oder Ablauf der Person:** Sperre und Übergabe der Betreuung beenden die Vertretung (Protokoll `admin_vertretung_beendet`); die Person und alle Betriebs-Admins bekommen dieselbe Mail wie beim Beenden von Hand. Wird die Betreuer-Person gesperrt oder läuft ihr Zugang ab ([Weitere Betreuer-Personen](../betreuer/betreuung.md)), hat sie auch keine Vertretung mehr.

## Protokoll und Technik

- Protokollarten `admin_vertretung_erteilt` (mit dem Ende als Zahl `bis`, Sekunden seit 1970) und `admin_vertretung_beendet`, jeweils mit der vertretenden Person als Ziel.
- Tabelle `cockpit.admin_vertretung` (Migration 0067), nie gelöscht. Die Datenbank hält die Grenze von 30 Tagen ein und lässt nach dem Erteilen nur noch das Ende einmal setzen.
- Routen: `POST /verwaltung/betrieb/betreuung/vertretung/erteilen` und `POST /verwaltung/betrieb/betreuung/vertretung/:id/beenden`, beide mit Herkunftsprüfung und dem Recht `betreuer_zugriff_freigeben`.
- Getestet in `test/admin-vertretung.test.ts` und `test/admin-vertretung-datenbank.test.ts`.
