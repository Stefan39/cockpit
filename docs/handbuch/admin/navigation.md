# Navigation einrichten

Die Seitennavigation gruppiert die Seiten der Module. Welche Gruppe ein Modul bekommt, steht in seinem Manifest. Unter **Verwaltung → System → Navigation** ändern Sie, wie die Gruppen heißen, in welcher Reihenfolge sie stehen, ob sie beim ersten Besuch offen oder zu sind und in welcher Gruppe ein Modul steht.

[Zurück zum Handbuch für Administratoren](README.md)

## Wer das darf

Wer das Recht „Erscheinungsbild ändern“ hat: der Betreuer und der Betriebs-Admin. Alle anderen sehen die Seite nicht (die Adresse antwortet wie eine unbekannte Seite).

Die Seite nennt alle Module mit Namen und Kennung, auch Fachmodule, die der Betreuer nicht freigegeben bekommen hat. Daten der Module zeigt sie nicht. Ob jemand ein Modul in der Navigation sieht, entscheidet weiterhin die Freigabe, nicht die Gruppe.

## Eine Gruppe umbenennen

![Verwaltung → System → Navigation mit zwei Gruppen](../bilder/verwaltung-navigation-desktop.png)

Tragen Sie bei der Gruppe einen Namen von höchstens 30 Zeichen ein und wählen Sie **Speichern**. Lassen Sie das Feld leer, gilt wieder der Name aus dem Manifest.

Die Erweiterungen des privaten Images stehen in der Gruppe „Erweiterungen“, sofern sie keine eigene Gruppe mitbringen (das private Image bringt „Pipeline“ mit). Jede Erweiterung ist ein eigener Eintrag in der Liste der Module und lässt sich einzeln in eine andere Gruppe verschieben; die Gruppe selbst benennen und ordnen Sie wie jede andere.

## Standard offen oder zu

„Standard“ gilt für jeden, der die Gruppe noch nie selbst auf- oder zugeklappt hat. Danach merkt sich der Browser die Wahl der Person. Die Gruppe mit der aktuellen Seite ist immer offen.

## Reihenfolge ändern

**Nach oben** und **Nach unten** tauschen die Gruppe mit ihrer Nachbarin. Hat noch keine Gruppe eine eigene Reihenfolge, gilt die gezeigte (zuerst nach Name sortiert). Der erste Klick legt für alle Gruppen die gezeigte Reihenfolge fest, damit sich beim Verschieben nur die beiden Gruppen ändern.

## Ein Modul in eine andere Gruppe stellen

Wählen Sie beim Modul die Zielgruppe und **Verschieben**. Für eine neue Gruppe tragen Sie stattdessen ins Feld „Oder neue Gruppe“ eine Kennung ein: Kleinbuchstaben, Ziffern und Bindestriche, höchstens 63 Zeichen, nicht mit einem Bindestrich beginnend (etwa `werkstatt`). Die neue Gruppe heißt zunächst wie ihre Kennung und steht am Ende der Navigation; Sie benennen und ordnen sie wie jede andere.

Eine Gruppe ohne Modul erscheint nicht in der Navigation und nicht auf dieser Seite.

## Was gespeichert wird

Jede Änderung hängt eine neue Zeile an. Frühere Stände und wer sie gesetzt hat, bleiben erhalten; gültig ist immer die jüngste Zeile. Eine Einstellung zu einer Gruppe oder einem Modul, die es nicht mehr gibt, bleibt wirkungslos und stört nichts.
