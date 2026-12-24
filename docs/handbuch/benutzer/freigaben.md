# Freigaben und Auswahl

[Zurück zum Handbuch](../README.md)

## Antwort freigeben (COPI-90)

Module mit `eingriffe: [antwort_freigeben]` und `freigabe:` (`docs/modul-vertrag.md`) zeigen auf der Detailseite oben den
**Antwortentwurf** des Agenten (jüngste Fassung aus der View). „Freigeben" führt ohne Skript auf eine Rückfrage
(`?bestaetigen=freigabe`), „Ja, freigeben" speichert die Freigabe dieser Fassung mit SHA-256 ihres Texts
(`cockpit.freigabe`, Migration 0038; Herkunft und signierte Bestätigung wie bei der Übernahme). Bis zum Versand lässt sie
sich zurückziehen; danach zeigt die Karte den Nachweis. Ändert der Agent den Entwurf, verfällt die Freigabe. Der Agent
fragt vor dem Senden `GET /intern/vorgaenge/freigabe` (Recht `vorgang_lesen`): nur die jüngste, ungesendete Fassung mit
genau diesem Text, nie in einem übernommenen Vorgang. Offene Freigaben stehen als Aufgabe oben im Posteingang.

## Demo-Modul Auswahl: Links, Statuswörter und Entscheiden (COPI-91)

Das neutrale Demo-Modul „Auswahl" (`docs/demo/auswahl.cockpit.yaml`, Fachschema `auswahl`) zeigt Vorschläge eines
Assistenten: ein Workflow meldet sie an einen Webhook, der in `auswahl.treffer` schreibt. Nur für den Betreuer. Dafür neu im Vertrag (`docs/modul-vertrag.md`):

- **`format: link`** mit Pflicht-Liste `domains`: Die Detailseite verlinkt eine URL nur bei `https` und erlaubtem Host,
  Text ist der Host, `noopener noreferrer`. Sonst bleibt sie Text. Die einzige Ausnahme von „nie verlinken".
- **`statuswoerter`**: eigene Wörter je Statusfarbe („Offen" statt „Achtung").
- **Spalte `marke`** (optional in der Modul-View): eine kurze Marke neben der Zeit in der Liste, etwa „Grenzfall".

**Entscheiden** (`eingriffe: [entscheiden]`, Abschnitt `entscheidung:`): eine Karte oben auf der Detailseite mit
Optionen je Stand (`wenn`), dem Entwurf des Agenten zum Kopieren und „Zurücknehmen". Gespeichert in
`cockpit.entscheidung` (Migration 0045, nie löschen, Protokoll), abgefragt vom Agenten über
`GET /intern/vorgaenge/entscheidungen` (Recht `vorgang_lesen`). In der Liste die Marke „Vorgemerkt · Name".

**Begründung und Verlauf** (ab Cockpit 2.1, COPI-260): Verlangt oder erlaubt das Modul bei einer Option eine Begründung
(`optionen[].begruendung`), steht in der Karte ein Textfeld „Begründung (Pflicht)" bzw. „(freiwillig)"; es gilt für die
Knöpfe darunter. Ist die Begründung Pflicht und das Feld leer oder nur Leerzeichen, ist sie länger als 2000 Zeichen oder
enthält sie Steuerzeichen oder unsichtbare Zeichen (Zeilenumbrüche und Tabulatoren sind erlaubt), bleibt die Seite stehen, nennt den
Grund und behält Ihren Text; gespeichert wird nichts, Sie wählen den Knopf noch einmal. Die Begründung steht nicht im
Protokoll. Unter der Karte zeigt der **Verlauf der Entscheidungen** die bisherigen Entscheidungen der Zeile (die jüngsten
100), die neueste oben, auch zurückgenommene (mit „Zurückgenommen von …") samt Begründung.

**Wer Begründungen und Verlauf sieht:** jeder, der die Detailseite sieht — auch wer selbst nicht entscheiden darf, und auch
der Betreuer, dem der Betriebs-Admin das Modul nur mit „Lesen" freigegeben hat. Dazu der Agent des Moduls.

Verlangt ein Modul für das Entscheiden ein eigenes Recht (`entscheidung.recht`, ab Cockpit 2.1), sehen Sie ohne dieses Recht
die Karte mit dem geltenden Stand, aber keine Knöpfe, und offene Zeilen erscheinen bei Ihnen nicht als Aufgabe unter
„Freigaben". Das Recht gibt Ihnen ein Betriebs-Admin über eine eigene Rolle.

Getestet in `test/entscheidung-begruendung-datenbank.test.ts`, `test/modul-ansicht.test.ts`, `test/modul-block.test.ts`, `test/modul-entscheidung-datenbank.test.ts`, `test/betreuer-zugriff-datenbank.test.ts` und `test/modulrechte-datenbank.test.ts`.

## Einträge erfassen (ab Cockpit 2.1, COPI-260)

Module mit dem Eingriff `erfassen` (etwa „Wissen" für Ideen) zeigen auf der Modulseite über der Liste einen Knopf, etwa
„Idee erfassen". Er führt zu einem Formular mit den Feldern, die das Modul festlegt: einzeiliger Text (höchstens 200
Zeichen), längerer Text (höchstens 10.000 Zeichen) oder eine Auswahl. Felder mit „(freiwillig)" dürfen leer bleiben.

Nach dem Absenden kehren Sie zur Modulseite zurück. Ihr Eintrag steht dort im Kasten **„Erfasst, wird übernommen"**, bis
der Agent des Moduls ihn übernommen hat — dann erscheint er als gewöhnliche Zeile in der Liste. Im Kasten sehen Sie nur
Ihre eigenen Einträge. Ändern oder löschen lässt sich ein erfasster Eintrag im Cockpit nicht.

Fehlt ein Pflichtfeld, ist ein Text zu lang, enthält er Steuerzeichen oder unsichtbare Zeichen (im längeren Text sind Zeilenumbrüche und Tabulatoren erlaubt) oder passt ein Wert nicht, bleibt das Formular mit einem Hinweis am Feld und
Ihren Eingaben stehen; gespeichert wird nichts. War die Seite zu lange offen, senden Sie das Formular noch einmal ab.

Ein **Betriebs-Admin** sieht im Kasten zusätzlich die noch nicht übernommenen Einträge der anderen und kann jeden offenen
Eintrag **verwerfen**: er wird markiert (nicht gelöscht, protokolliert) und vom Agenten nicht mehr übernommen. Ein schon
übernommener Eintrag lässt sich nicht mehr verwerfen. War die Seite zu lange offen, verwirft der Knopf nichts; die Modulseite
sagt es oben im Kasten, dann noch einmal wählen. Verlangt
das Modul für das Erfassen ein eigenes Recht (`erfassen.recht`), sehen Sie den Knopf nur mit diesem Recht; es gibt Ihnen
ein Betriebs-Admin über eine eigene Rolle.

Getestet in `test/erfassung.test.ts`, `test/erfassung-datenbank.test.ts` und `test/intern-erfassung-datenbank.test.ts`.

## Ein anderes Modul beauftragen (ab Cockpit 2.6, COPI-260)

Module mit dem Eingriff `beauftragen` zeigen auf der Detailseite passender Einträge eine Karte mit einem Knopf, etwa „Ticket
erzeugen" an einer geplanten Idee. Ein Klick übergibt Titel und Beschreibung des Eintrags, so wie sie in diesem Moment sind, an ein
anderes Modul; dessen Agent erledigt den Rest. Die Karte zeigt den Stand:

![Detailseite einer Anfrage: oben die Karte „Reinigung beauftragen“ mit dem Knopf und dem Satz, dass der Agent die Aufgabe anlegt](../bilder/modul-auftrag-desktop.png)

- **Beauftragt:** von wem und wann. Solange der Agent noch nicht begonnen hat, können Sie den Auftrag **zurückziehen** und danach neu
  erteilen.
- **In Arbeit:** der Agent hat angenommen; zurückziehen geht nicht mehr.
- **Erledigt:** der gemeldete Schlüssel als Link, er öffnet in einem neuen Tab. Ein zweiter Auftrag am selben Eintrag ist dann nicht
  möglich.

Fehlt der Knopf, passt der Eintrag nicht (etwa eine Idee, die noch nicht geplant ist), das andere Modul ist nicht aktiv, oder Ihnen
fehlt das Recht dafür (`recht` des Auftrags); das Recht gibt Ihnen ein Betriebs-Admin über eine eigene Rolle. War jemand schneller, sagt es
die Seite, und es entsteht kein zweiter Auftrag.

Zeigt die Karte keinen Knopf, sondern „Nicht möglich, solange beim Modul unter „Einrichten“ keine erlaubten Domains
eingetragen sind.“, fehlt beim Modul die Angabe, wohin der Link des Ergebnisses führen darf. Sie trägt ein, wer Module
installieren darf.

![Mobilansicht eines erledigten Auftrags: Marke „Erledigt“, darunter der Link REIN-14 und von wem und wann beauftragt wurde](../bilder/modul-auftrag-erledigt-mobil.png)

Getestet in `test/auftrag-block.test.ts`, `test/auftrag-datenbank.test.ts` und `test/intern-auftrag-datenbank.test.ts`.

## Anhänge (COPI-110)

Module mit `anhaenge:` (`docs/modul-vertrag.md`, „Anhänge") zeigen auf der Detailseite unter dem Mailtext die **Anhänge**
der Zeile. Das Cockpit stuft jeden nach Endung **und** ersten Bytes ein (`src/module/anhang-pruefung.ts`):

| Klasse | Wann | Was geht |
| --- | --- | --- |
| normal | alles andere | Warnseite, eine Bestätigung, Download |
| Warnung | Archive, Office mit Makros (auch das alte Format), HTML, SVG, **Widerspruch** zwischen Endung und Inhalt | Warnseite mit Pflicht-Haken, „Abbrechen" ist der primäre Knopf |
| gesperrt | ausführbar nach Endung (`.exe`, `.js`, `.lnk`, …) oder Inhalt (MZ/PE, ELF, Mach-O) | nichts — nie auslieferbar, auch nicht per Formular |
| liegt im Postfach | kein Inhalt im Cockpit (über 10 MB, oder nach der Frist entfernt, COPI-102) | nichts |

Der Download geht nur über die Warnseite (`GET /module/:kennung/:id/anhang/:anhang`) und deren Formular (`POST` auf
dieselbe Adresse): Herkunft, signierte Bestätigung (an Konto, Modul, Vorgang, Anhang und SHA-256 gebunden, 10 Minuten),
die Zeile muss in der Modul-View stehen. Höchstens 10 MB, höchstens zwei Downloads gleichzeitig, 10 s Zeitgrenze. Die
Antwort ist immer `attachment` (`application/octet-stream`, bereinigter Name nach RFC 5987, `nosniff`, `no-store`, CSP
`sandbox; default-src 'none'`, `Cross-Origin-Resource-Policy: same-origin`). Jeder Download steht in
`cockpit.anhang_download` (Migration 0044, unveränderlich) und im Protokoll (`anhang_heruntergeladen`).

Getestet in `test/anhang-pruefung.test.ts` (Einstufung, Bereinigung, Header) und `test/modul-anhaenge-datenbank.test.ts`
(Liste, Warnseiten, Download, jede Abweisung, Größe, Parallelität, Nachweis).
