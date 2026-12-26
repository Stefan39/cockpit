# Mit Modulen arbeiten

[Zurück zum Handbuch](../README.md)

Diese Seite zeigt, was in einem Modul zu sehen ist und was Sie als Betriebs-Admin dort zusätzlich können. Freigeben, entscheiden,
erfassen, beauftragen und Anhänge laden Sie wie alle anderen. Das steht im Handbuch für Benutzer unter
[Freigaben und Entscheidungen](../benutzer/freigaben.md).

Welche Möglichkeiten ein Modul hat, legt sein Anbieter fest. Nicht jedes Modul kann alles.

## Listen lesen und filtern

Die meisten Module zeigen eine Liste oder Kacheln. Ein Klick auf einen Eintrag öffnet ihn. Die Farbe zeigt den Stand: **Läuft**,
**Achtung** oder **Störung**.

Bei manchen Modulen stehen über der Liste Auswahlfelder:

1. Wählen Sie im Feld einen Wert, zum Beispiel ein Objekt.
2. Wählen Sie **Filtern**.
3. Mit **Filter aufheben** sehen Sie wieder alles.

![Das Modul „Anfragen“, gefiltert nach dem Objekt „Ferienhaus A“: Auswahlfeld, „Filtern“ und „Filter aufheben“, darunter zwei Einträge](../bilder/modul-filter-desktop.png)

Der Filter bleibt erhalten, wenn Sie einen Eintrag öffnen und zurückgehen. Brauchen Sie ihn öfter, legen Sie die gefilterte Seite im
Browser als Lesezeichen ab.

## Kennzahlen auswerten

Manche Module zeigen statt einer Liste Zahlen, zum Beispiel Kosten oder neue Kunden.

![Eine Seite mit Kennzahlen: oben die Zeiträume, darunter Zahlen, Trichter, Balken je Tag und ein Vergleich je Standort](../bilder/modul-kennzahlen-desktop.png)

- **Zeitraum:** Wählen Sie oben **Heute**, **7 Tage**, **30 Tage**, **Monat** oder **Vormonat**.
- **Vergleich:** Unter vielen Zahlen steht „Zeitraum davor“. Das ist der Wert der gleich langen Zeit direkt davor.
- **Trichter:** Er zeigt, wie viele von einer Stufe zur nächsten kommen, etwa von der Anfrage zum Auftrag.
- **Nur einen Teil ansehen:** Ist ein Name in der Aufteilung unterstrichen, zeigt ein Klick alle Zahlen nur für ihn. **Filter
  aufheben** führt zurück.
- **Ein Strich „–“** heißt: Es gibt noch nichts, womit gerechnet werden kann.
- **„Wie belastbar sind die Zahlen?“** Steht dieser Abschnitt da, erklärt er, woher die Zahlen kommen und was ihnen fehlt.

## Einen Vorgang selbst übernehmen

Wollen Sie, dass die Agenten sich aus einem Vorgang heraushalten, öffnen Sie ihn und wählen Sie **Übernehmen**. Liegt ein Entwurf
oder eine Entscheidung vor, heißt der Knopf **Selbst übernehmen**. Alle sehen dann, wer ihn hat. Mit **Zurückgeben** sind die
Agenten wieder zuständig.

**Als Betriebs-Admin** können Sie auch Vorgänge zurückgeben, die jemand anderes übernommen hat, etwa wenn die Person krank ist.

## Hängende Einträge verwerfen

Was Ihre Mitarbeiter erfassen, wartet, bis der Agent es übernimmt. Als Betriebs-Admin sehen Sie auf der Seite des Moduls auch die
Einträge der anderen, im Kasten **Offene Erfassungen anderer**.

**Bleibt dort etwas lange liegen,** arbeitet meist der Agent nicht. Fragen Sie zuerst Ihren Betreuer. Der Eintrag geht nicht verloren
und wird übernommen, sobald der Agent wieder läuft.

**Verwerfen** nimmt einen Eintrag weg, zum Beispiel wenn er doppelt ist. Das Cockpit fragt nicht nach.

## Wenn ein Auftrag nicht weiterkommt

**Er bleibt auf „Beauftragt“ oder „In Arbeit“.**
Meist läuft der zuständige Agent nicht, oder das Programm, in dem er arbeitet, hat den Auftrag abgelehnt. Fragen Sie Ihren Betreuer.
Der Auftrag bleibt so lange bestehen.

**„Nicht möglich, solange …“**
Bei dem Modul, in dem Sie gerade sind, fehlen die [erlaubten Domains](module.md#ein-modul-einrichten). Öffnen Sie
**Verwaltung → Module**, wählen Sie bei diesem Modul **Einrichten** und tragen Sie sie ein.

## Wenn etwas nicht klappt

**„Dieses Modul ist gerade nicht verfügbar.“**
Das Cockpit kann die Daten des Moduls nicht lesen. Laden Sie die Seite später neu. Bleibt es dabei, sagen Sie Ihrem Betreuer Bescheid.

**„Noch keine Werte in diesem Zeitraum“**
Wählen Sie einen längeren Zeitraum. Bei einem neuen Modul hat vielleicht noch kein Agent Zahlen gemeldet.

**„Die Mietzeit dieses Moduls ist am … abgelaufen. …“**
Ihre Daten bleiben lesbar. Wie es weitergeht, steht unter
[Gekaufte und gemietete Module](module.md#gekaufte-und-gemietete-module).

**Ein Mitarbeiter sieht das Modul nicht.**
Manche Module sind nur für Betriebs-Admins gedacht. Mit einer [eigenen Rolle](rollen.md#eine-eigene-rolle-anlegen) geben Sie es
einzelnen Mitarbeitern frei.
