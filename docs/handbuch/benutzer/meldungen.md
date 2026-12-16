# Glocke und Meldungen

[Zurück zum Handbuch](../README.md)

## Meldungen (Epic E3, COPI-43)

Die Seite **Meldungen** (`/meldungen`) und „Letzte Meldungen" auf der Übersicht zeigen, was sich im Betrieb geändert
hat, aufgebaut wie im Prototyp: Suche, Filter (Alle, Warnung, Fehler, Info), je Zeile ein Symbol in der Farbe des Status,
der Text und „vor 2 Std. · Rechnungs-Agent".

- **Eine Meldung ist ein Wechsel:** ein Befund, dessen Status oder Text sich gegenüber dem vorigen derselben Wache
  geändert hat. Eine Wache, die alle fünf Minuten „Alles läuft." meldet, ergibt eine Meldung, nicht hundert.
- **Getrennt je Sicht, in der Abfrage** (`src/status/meldungen-speicher.ts`): Betriebs-Admin und Mitarbeiter lesen nur
  kundensichtbare Befunde, ihren Klartext und den Anzeigenamen — keine Kennung, auch nicht für die Suche; auch der
  Wechsel wird nur unter den sichtbaren bestimmt. Der Betreuer (Recht `rohbefunde_sehen`) liest alle, mit Rohbefund,
  Kennung und der Marke „nur intern".
- **Ohne Skript:** die Filter sind Links, die die Suche mitnehmen; die Suche ist ein GET-Formular, das den Filter behält.
  „Warnung" ist Gelb, „Fehler" Rot, „Info" Grün. Die Suche ist `ILIKE`, `%`, `_` und `\` gelten wörtlich; höchstens 100
  Zeichen. Die Seite zeigt die 50 neuesten, die Übersicht die drei neuesten.
- Alles wird maskiert, nichts verlinkt; `no-store`.

Getestet in `test/status-meldungen.test.ts` (Filter, Anzeige), `test/meldungen-speicher-datenbank.test.ts` (Wechsel,
Trennung, Suche, Filter) und `test/meldungen-datenbank.test.ts` (die Seite je Rolle, mit echten Sitzungen).
