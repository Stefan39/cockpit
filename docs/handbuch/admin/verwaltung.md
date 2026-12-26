# Verwaltung

Die Seite **Verwaltung** (`/verwaltung`) bündelt, was Sie an der Instanz einstellen. Sie steht in der Seitennavigation unten, über „Mein Konto“. Seit COPI-259 ersetzt sie die frühere Seite „Mehr“ und den Einstellungen-Teil für die Instanz.

[Zurück zum Handbuch für Administratoren](README.md)

## Zwei Bereiche

![Die Seite Verwaltung](../bilder/verwaltung-start-desktop.png)

**System** erscheint, wenn Sie das Recht „Erscheinungsbild ändern“ oder „Update beantragen“ haben:

| Eintrag | Adresse | Wer |
| --- | --- | --- |
| Erscheinungsbild | `/verwaltung/system/erscheinungsbild` | Betreuer, Betriebs-Admin |
| Navigation | `/verwaltung/system/navigation` | Betreuer, Betriebs-Admin ([Navigation einrichten](navigation.md)) |
| Dashboards | `/verwaltung/system/dashboards` | Betreuer, Betriebs-Admin ([Dashboards der Rollen](dashboards.md)) |
| Rollen | `/verwaltung/system/rollen` | Betreuer, Betriebs-Admin ([Eigene Rollen](rollen.md#eigene-rollen)) |
| Module | `/verwaltung/system/module` | Betreuer, Betriebs-Admin ([Module hinzufügen](module.md#module-hinzufügen-copi-261)); wer System sieht, ohne installieren zu dürfen, kommt von hier auf `/module` ([Module](module.md)) |
| Updates | `/verwaltung/system/updates` | wer System sieht oder Module installieren darf; je Reiter eigene Rechte ([Updates](updates.md)) |

**Betrieb und Daten** erscheint, wenn Sie „Benutzer sehen“ oder „Betreuer-Zugriff freigeben“ haben:

| Eintrag | Adresse | Wer |
| --- | --- | --- |
| Benutzer | `/benutzer` | Betreuer, Betriebs-Admin ([Benutzer](benutzer.md)) |
| Einladen | `/einladung` | wer einladen darf ([Einladungen](einladungen.md)) |
| Betreuung | `/verwaltung/betrieb/betreuung` | Betriebs-Admin ändert, der Betreuer sieht den Stand ([Betreuer-Zugriff auf Fachmodule](betreuer-zugriff.md)) |

Wer weder das eine noch das andere Recht hat (der Mitarbeiter), sieht den Eintrag „Verwaltung“ nicht; die Adresse antwortet wie eine unbekannte Seite.

## Das Erscheinungsbild

Hier laden Sie ein eigenes Logo als App-Symbol hoch oder setzen auf den Standard zurück. Das Logo ist eine PNG-, JPEG- oder WebP-Datei, die längere Seite mindestens 512 Pixel lang, höchstens 5 MB groß; SVG geht nicht. Wer das Cockpit schon [auf dem Handy](../benutzer/app.md) hat, sieht das neue Symbol auf dem iPhone erst, wenn er es neu zum Home-Bildschirm hinzufügt, auf Android nach einiger Zeit von selbst. Nach dem Speichern oder Zurücksetzen kehren Sie auf diese Seite zurück.

Darunter steht **Hell und Dunkel** (COPI-259): der Standard der Instanz, „System“ (folgt dem Gerät), „Hell“ oder „Dunkel“. Er gilt für alle, die in [Mein Konto](../benutzer/mein-konto.md) keine eigene Wahl getroffen haben; eine eigene Wahl, auch „Wie System“, geht vor. Jede Änderung wird als neue Zeile mit Ihrem Namen angehängt, die jüngste gilt. Die Anmeldeseite hat kein Konto und folgt weiter dem Gerät bzw. dem Cookie des Browsers.

## Was sich gegenüber den Einstellungen geändert hat

Die Rechte sind wie vorher, mit einer Ausnahme (Versionen, siehe erster Punkt); die Orte sind neu:

- Versionen, Freigabemodus und Update-Antrag: **Verwaltung → Updates** (vorher Abschnitt „Versionen“). Ausnahme: Der Mitarbeiter sah dort bisher einen Satz je Bereich; die Seite gehört jetzt zum Bereich System und ist für ihn nicht mehr erreichbar.
- Betreuer-Zugriff: **Verwaltung → Betreuung**.
- App-Symbol: **Verwaltung → Erscheinungsbild**.
- Anmeldung & Sicherheit, Benachrichtigungen: **Mein Konto** ([Mein Konto](../benutzer/mein-konto.md)).
- Alte Lesezeichen: `/einstellungen` leitet auf `/konto`, `/mehr` auf `/verwaltung` (ohne Verwaltungsrecht auf das Dashboard).
- Die Formulare senden weiter an die bisherigen Adressen unter `/einstellungen/…`; danach geht es auf die neue Seite zurück.
