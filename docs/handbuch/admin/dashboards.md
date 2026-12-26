# Dashboards der Rollen

Jede Rolle kann ein eigenes Dashboard haben. Es ist das Start-Dashboard aller Konten dieser Rolle, solange sie kein anderes als Start gewählt haben. Ohne Dashboard der Rolle gilt der Kern-Standard des Cockpits. Wie Benutzer eigene Dashboards anlegen und teilen, steht unter [Dashboard](../benutzer/dashboard.md).

[Zurück zum Handbuch für Administratoren](README.md)

## Wer das darf

Wer das Recht „Erscheinungsbild ändern“ hat: der Betreuer und der Betriebs-Admin. Beide dürfen die Dashboards aller Rollen anlegen, bearbeiten und entfernen. Alle anderen sehen die Seite nicht (die Adresse antwortet wie eine unbekannte Seite).

## Ein Dashboard für eine Rolle anlegen

![Die Dashboards der Rollen unter Verwaltung](../bilder/verwaltung-dashboards-desktop.png)

Unter **Verwaltung → System → Dashboards** (`/verwaltung/system/dashboards`) steht jede Rolle mit ihrem Dashboard oder „Kern-Standard“. **Anlegen** kopiert den Kern-Standard der Rolle (im alten Aussehen) in ein eigenes Dashboard „Dashboard <Rolle>“ und öffnet es zum Bearbeiten:

| Rolle | Kern-Standard |
| --- | --- |
| Betreuer | Offene Freigaben, Zustand, KI-Verbrauch, Agenten-Status, Letzte Meldungen |
| Betriebs-Admin | Letzte Meldungen, Agenten-Status, die Übersichten der Module, die die Rolle sieht |
| Mitarbeiter | Letzte Meldungen, die Übersichten der Module, die die Rolle sieht |

![Ein eigenes Dashboard der Rolle Betriebs-Admin am Rechner](../bilder/dashboard-admin-desktop.png)

![Dasselbe Dashboard am Handy](../bilder/dashboard-admin-mobil.png)

Je Rolle gibt es höchstens ein Dashboard. Ein zweites Anlegen weist die Seite mit einer Meldung ab.

## Bearbeiten

Bearbeitet wird wie ein eigenes Dashboard: Widgets auf dem 12-Spalten-Raster mit der Maus verschieben und in der Größe ändern, alternativ über die Felder „Platz und Größe genau einstellen“, dazu Hinzufügen und Entfernen (Einzelheiten unter [Dashboard](../benutzer/dashboard.md#kästen-verschieben-und-in-der-größe-ändern)). Ein neu angelegtes Rollen-Dashboard hat zunächst das alte Aussehen des Kern-Standards (3 Spalten, Höhe nach Inhalt); das Raster gilt, sobald Sie einmal **Fertig** gewählt oder eine Anordnung über die Felder gespeichert haben. Die Anordnung gilt für alle Konten der Rolle; auf dem Telefon stehen die Widgets in einer Spalte untereinander. Der Katalog zeigt nur Widgets, die **die Rolle** sehen darf, nicht die, die Sie selbst sehen: für Mitarbeiter fehlen also etwa „Server-Zustand“ und „KI-Verbrauch“. Beim Anzeigen prüft das Cockpit jedes Widget noch einmal gegen das Konto, das das Dashboard sieht. Ein Widget, dessen Modul abgeschaltet wird oder für das ein Recht fehlt, fällt dann still weg.

Fachmodule sieht der Betreuer nur mit Ihrer Freigabe ([Betreuer-Zugriff](betreuer-zugriff.md)). Ohne Freigabe stehen sie auch nicht im Katalog für das Dashboard der Rolle Betreuer.

Ein Widget, das ein Modulrecht verlangt, steht im Katalog einer Rolle, wenn die Rolle dieses Recht ohne eigene Rolle hat (Betriebs-Admin immer, Betreuer in Betriebsmodulen und bei „Lesen und entscheiden“, Mitarbeiter nie; siehe [Rollen](rollen.md)). Für Mitarbeiter mit einer eigenen Rolle erscheint es trotzdem auf ihrem eigenen Dashboard.

**Fertig** speichert die Anordnung und führt zurück zu **Verwaltung → System → Dashboards**: das Dashboard einer anderen Rolle als Ihrer eigenen können Sie bearbeiten, aber nicht als Ihr Dashboard ansehen.

Rollen-Dashboards werden nicht geteilt: sie gelten schon für die ganze Rolle.

## Entfernen

**Dashboard entfernen** im Bearbeiten-Modus nimmt das Dashboard der Rolle weg; die Rolle startet danach wieder mit dem Kern-Standard, und **Anlegen** steht wieder bereit. Gelöscht wird nichts, das Dashboard ist nur als entfernt markiert.

## Einstellungen einzelner Widgets

Widgets können künftig Einstellungen haben (etwa einen Zeitraum). Bisher erklärt kein Widget eine; das Formular dafür kommt mit dem ersten solchen Widget.
