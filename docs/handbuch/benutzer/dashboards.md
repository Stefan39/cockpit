# Dashboards anlegen, ordnen und teilen

Ein Dashboard ist eine Seite aus Widgets: kleine Kästen wie „Letzte Meldungen“, „Agenten-Status“ oder die Übersicht eines Moduls. Sie sehen Ihr **Start-Dashboard** auf der Startseite. Weitere Dashboards wählen Sie über die Reiter darüber.

[Zurück zum Handbuch für Benutzer](README.md)

## Welches Dashboard beim Start erscheint

![Start-Dashboard des Betriebs-Admins am Rechner](../bilder/dashboard-admin-desktop.png)

![Start-Dashboard des Betreuers am Telefon](../bilder/dashboard-betreuer-mobil.png)

![Start-Dashboard des Mitarbeiters am Rechner](../bilder/dashboard-mitarbeiter-desktop.png)

![Start-Dashboard des Mitarbeiters am Telefon](../bilder/dashboard-mitarbeiter-mobil.png)

![Start-Dashboard des Betreuers am Rechner](../bilder/dashboard-betreuer-desktop.png)

![Start-Dashboard des Betriebs-Admins am Telefon](../bilder/dashboard-admin-mobil.png)

1. das Dashboard, das Sie selbst als Start gewählt haben, solange Sie es noch sehen;
2. sonst das Dashboard Ihrer Rolle, wenn Ihre Verwaltung eines angelegt hat;
3. sonst der Kern-Standard Ihrer Rolle (er heißt „Dashboard“; im Reiter „Start“ erscheint er nicht doppelt): für Mitarbeiter „Letzte Meldungen“ und die Übersichten der Module, die Sie sehen; für den Betriebs-Admin zusätzlich „Agenten-Status“.

Ein Dashboard hat höchstens 30 Widgets, ein Konto höchstens 20 eigene Dashboards; darüber antwortet das Cockpit mit einem Hinweis, ohne etwas zu ändern. Ein anderes Dashboard machen Sie mit **Als Start-Dashboard** zum Start; den Weg zurück zeigt Mein Konto. Die Wahl gilt, bis Sie eine neue treffen. Ist das gewählte Dashboard entfernt oder nicht mehr mit Ihnen geteilt, gilt wieder das Dashboard Ihrer Rolle.

## Was Sie sehen

Manche Widgets eines Moduls sind **persönlich**: sie zeigen nur, was Ihrem Konto zugeordnet ist, erkannt an der E-Mail-Adresse Ihres Kontos, auch auf einem geteilten Dashboard. Ist Ihnen nichts zugeordnet, steht dort „Keine Einträge für Sie.“. Ist eine Kachel verlinkt (der Titel ist unterstrichen), öffnet ein Klick den Eintrag im Modul.

Jedes Widget lädt für sich. Ein langsames Widget hält die anderen nicht auf; nach 10 Sekunden zeigt es „Dieses Widget lässt sich gerade nicht laden.“ Laden Sie die Seite dann später neu.

Sie sehen nur Widgets, die Sie sehen dürfen. Steht auf einem geteilten Dashboard ein Widget, für das Ihnen das Recht fehlt, erscheint es bei Ihnen nicht, und die Seite verrät auch nicht, dass es dort steht. Ein Widget eines abgeschalteten Moduls fehlt ebenso still.

Ohne JavaScript steht statt jedes Widgets ein Link, der es einzeln öffnet; im Editor bleiben die Felder unter „Platz und Größe genau einstellen“ nutzbar.

## Ein eigenes Dashboard anlegen

Unter dem Raster öffnen Sie **Neues Dashboard**, geben einen Titel mit höchstens 60 Zeichen ein und wählen **Anlegen**. Das neue Dashboard ist zunächst leer und öffnet sich zum Bearbeiten. Nur Sie sehen es, bis Sie es teilen.

## Das Raster

Ab 1024 Pixeln Breite liegen die Widgets auf einem Raster mit **12 Spalten**. Jedes Widget hat einen festen Platz mit Spalte, Zeile, Breite und Höhe; die Zeilenhöhe ist fest. Ist der Inhalt höher als das Widget, scrollt er im Widget, der Kopf mit dem Titel bleibt stehen. Ein Schatten am unteren Rand zeigt, dass es weitergeht; mit der Tabulatortaste erreichen Sie den scrollbaren Bereich auch ohne Maus.

Auf Telefon und Tablet (unter 1024 Pixeln) stehen die Widgets untereinander in einer Spalte, sortiert nach Zeile, dann nach Spalte.

**Bestehende Dashboards behalten zunächst ihr altes Aussehen** (3 Spalten, Höhe nach Inhalt). Das Raster gilt für ein Dashboard erst, sobald Sie eine geänderte Anordnung speichern, mit **Fertig** oder über die Felder (siehe unten); **Fertig** ohne Änderung lässt das alte Aussehen unverändert. Der Kern-Standard bleibt im alten Aussehen; **Anlegen** (bei den Dashboards der Rollen) kopiert ihn so.

## Bearbeiten

![Ein Dashboard im Bearbeiten-Modus](../bilder/dashboard-bearbeiten-desktop.png)

**Bearbeiten** erscheint an Ihren eigenen Dashboards. Im Bearbeiten-Modus liegen die Widgets als Karten auf dem Raster, mit Titel, Spalte, Zeile und Größe:

- **Verschieben:** Ziehen Sie ein Widget mit der Maus an seinem Kopf an die neue Stelle.
- **Größe ändern:** Ziehen Sie die rechte untere Ecke des Widgets.
- **Fertig** speichert die ganze Anordnung auf einmal und führt zurück zum Dashboard. **Abbrechen** verwirft die mit der Maus gemachten Änderungen seit dem Öffnen.
- **Hinzufügen**, **Entfernen** und die Felder (**Übernehmen**) speichern sofort und laden die Seite neu; nicht mit **Fertig** gespeicherte Mausänderungen gehen dabei verloren. Ordnen Sie daher zuerst an und klicken Sie **Fertig**, und fügen Sie erst danach Widgets hinzu oder entfernen Sie welche.
- **Entfernen** nimmt das Widget vom Dashboard.

Das Cockpit weist eine Anordnung ab, wenn sich Widgets überlappen, ein Widget kleiner als seine Mindestgröße wird oder über den Rand hinausragt. Es erscheint ein Hinweis und es wird nichts gespeichert; Ihr bisheriges Dashboard bleibt, wie es war. Die Mindestgröße gibt das Widget vor.

### Platz und Größe genau einstellen

Unter 1024 Pixeln Breite lassen sich Widgets nicht mit der Maus anordnen. Dafür hat jedes Widget die Felder **Platz und Größe genau einstellen**: **Spalte** (1 bis 12), **Zeile** (1 bis 200, Zeile plus Höhe höchstens 200 Zeilen), **Breite** in Spalten (1 bis 12) und **Höhe** in Zeilen (1 bis 16), jeweils ab 1 gezählt. Die Mindestgröße ist das Vierfache der Größe im Manifest des Widgets: ein Widget der Größe 1x1 muss mindestens 4 × 4 haben. Die Felder funktionieren auf jedem Gerät und auch ohne JavaScript. Es gelten dieselben Regeln wie beim Ziehen: überlappende oder zu kleine Angaben werden abgewiesen, und nichts wird gespeichert.

„Nach vorn“, „Nach hinten“ und die Größenauswahl gibt es nicht mehr; die Reihenfolge ergibt sich aus dem Platz.

### Widgets hinzufügen

Unter **Widget hinzufügen** wählen Sie ein Widget. Es kommt in seiner Standardgröße auf das Dashboard; danach verschieben Sie es oder ändern seine Größe. Der Katalog zeigt nur Widgets, die jeder sehen darf, der das Dashboard sieht: bei einem geteilten Dashboard also nur, was auch die Rollen sehen dürfen, mit denen Sie es teilen. Ist im Raster kein Platz mehr frei, weist das Cockpit das Hinzufügen mit einem Hinweis ab.

## Teilen

![Ein mit Rollen geteiltes Dashboard, hier aus Sicht eines Mitarbeiters](../bilder/dashboard-geteilt-desktop.png)

Ein eigenes Dashboard teilen Sie mit **Rollen**, nicht mit einzelnen Personen: kreuzen Sie unter **Teilen** die Rollen an und wählen Sie **Teilen speichern**. Ein Haken weg nimmt die Freigabe zurück. Wer es geteilt bekommt, sieht es als Reiter und kann es als Start wählen, aber nicht bearbeiten.

## Entfernen

**Dashboard entfernen** im Bearbeiten-Modus nimmt das Dashboard weg, auch für alle, mit denen es geteilt war. Das Cockpit löscht nichts endgültig: das Dashboard ist nur als entfernt markiert.
