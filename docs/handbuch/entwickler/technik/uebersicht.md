# Übersicht, Meldungen und Agenten: Umsetzung

[Zurück zum Handbuch](../../README.md)

Die Startseite `/` zeigt von oben nach unten: die Statuskarte und die Kacheln der Wachen, die Reihe „Zu tun“ (im Code so genannt, auf
der Seite ohne Überschrift), darunter das Start-Dashboard aus Widgets.

![Start-Dashboard des Betreuers am Rechner](../../bilder/dashboard-betreuer-desktop.png)

![Start-Dashboard des Betreuers am Telefon](../../bilder/dashboard-betreuer-mobil.png)

## Statuskarte und Kacheln

Oben steht ein Satz zum Betrieb mit dem Text dazu und bei Rot oder Gelb „Jetzt ansehen“ (zu den Meldungen), darunter je Wache eine
kompakte Kachel: Name und „Läuft · vor 4 Min. geprüft“ (Zustand als Farbe **und Wort**: `Läuft`, `Achtung`, `Störung`; Farbe allein
ist keine Auskunft). Die schwerste Farbe steht zuerst, danach nach Namen. Das Cockpit **übersetzt nichts**: der Text ist der
Klartext, den der Schreiber des Befunds mitgeliefert hat.

| Sicht | Wer | Was sie zeigt |
| --- | --- | --- |
| Kunde | Betriebs-Admin, Mitarbeiter — und jedes Konto mit unbekannter Rolle | nur Wachen mit einem **kundensichtbaren** Befund, und von ihm allein Farbe, Klartext und „zuletzt geprüft" |
| Betreuer | Recht `rohbefunde_sehen` (nur der Betreuer) | jede Wache mit dem jüngsten Befund gleich welcher Sichtbarkeit: Rohbefund, Kennung, „für Kunden sichtbar"/„nur intern", der Klartext des Kunden |

| Statuskarte | Wenn |
| --- | --- |
| „Noch keine Meldungen" | keine Kachel |
| „Alles läuft" | alle grün |
| „Alles läuft, N Sache(n) im Blick" | mindestens eine gelb, keine rot |
| „N Sache(n) braucht/brauchen Ihre Aufmerksamkeit" | mindestens eine rot |

Darunter steht der Text der ersten Kachel der schwersten Farbe; das Cockpit erfindet keinen.

- **Die Trennung liegt in der Abfrage, nicht in der Vorlage.** Die Kundenabfrage (`src/status/uebersicht-speicher.ts`)
  liest keinen Rohbefund und keine Herkunft und liefert eine Wache ohne kundensichtbaren Befund gar nicht erst — der
  Kunde erfährt nicht, dass es sie gibt. Die Eingabe der Kundensicht (`KundenZeile`) hat kein Feld für einen Rohbefund,
  und die Kachel hat keins für die Kennung (sie dient nur der festen Reihenfolge).
  Ein interner Befund ändert die Kundenseite deshalb nicht, auch nicht Farbe oder „zuletzt geprüft"; die Seite ist mit
  und ohne interne Befunde **byteidentisch** (getestet).
- **Der jüngste Befund ist der zuletzt eingetroffene** (`id`), nicht der mit dem spätesten Zeitpunkt: springt die
  Uhr zurück, gilt der neueste Befund trotzdem.
- **Die Farbe folgt `wachenZustand`:** eine ausbleibende Wache wird gelb (Kachel und „zuletzt geprüft" in Warnfarbe),
  ein gemeldetes Rot bleibt rot. Bei der Kundensicht zählt der Herzschlag des sichtbaren Befunds, beim Betreuer der der
  Wache selbst.
- **Alles wird maskiert, nichts verlinkt** (Text vom Agenten kann Fremdtext enthalten). Die Seite hat
  `Cache-Control: no-store`; die Sicht wird bei jeder Anfrage aus der **frisch gelesenen** Rolle bestimmt, ein
  entzogenes Recht wirkt also sofort.

Getestet in `test/status-uebersicht.test.ts` (die reinen Funktionen), `test/status-uebersicht-datenbank.test.ts`
(die Abfragen), `test/uebersicht-datenbank.test.ts` (die Seite je Rolle, mit echten Sitzungen), dazu
`test/layout.test.ts` und `test/kontrast.test.ts` (Vorlagen und Farbpaare).

## Widgets und Dashboards

- **Welches Dashboard startet:** die eigene Wahl des Kontos, solange es das Dashboard noch sieht; sonst das Dashboard der Rolle; sonst
  der Kern-Standard der Rolle. Er heißt „Dashboard“ und erscheint im Reiter „Start“ nicht doppelt.
- **Jedes Widget lädt für sich** (`/widget/<schlüssel>`), nach 10 Sekunden zeigt es den Fehlertext. Eine 404 (kein Recht, Modul
  abgeschaltet) nimmt den Platzhalter still weg; die Seite verrät nicht, dass dort etwas stand.
- **Persönliche Widgets** erkennen das Konto an der E-Mail-Adresse, auch auf einem geteilten Dashboard.
- **Raster:** ab 1024 Pixeln 12 Spalten mit fester Zeilenhöhe, darunter eine Spalte, sortiert nach Zeile, dann nach Spalte. Ein
  bestehendes Dashboard behält sein altes Aussehen (3 Spalten, Höhe nach Inhalt), bis eine geänderte Anordnung gespeichert wird;
  „Fertig“ ohne Änderung lässt es unverändert. Der Kern-Standard bleibt im alten Aussehen, „Anlegen“ bei den Dashboards der Rollen
  kopiert ihn so.
- **Zu hoher Inhalt** scrollt ab 1024 Pixeln im Widget, der Kopf mit dem Titel bleibt stehen. Ein Schatten am Rand zeigt, dass es
  weitergeht; der scrollende Bereich ist mit der Tabulatortaste erreichbar.
- **Mindestgröße:** das Vierfache der Größe im Manifest des Widgets; ein Widget der Größe 1x1 braucht mindestens 4 × 4. Grenzen der
  Felder: Spalte 1 bis 12, Zeile 1 bis 200 (Zeile plus Höhe höchstens 200), Breite 1 bis 12, Höhe 1 bis 16.
- **Katalog:** nur Widgets, die der ganze Kreis sehen darf, der das Dashboard sieht, bei einem geteilten also auch jede Rolle, mit der
  es geteilt ist. Beim Anzeigen wird jedes Widget erneut geprüft.
- **Ohne JavaScript** steht statt jedes Widgets ein Link, der es einzeln öffnet; im Editor bleiben die Felder unter „Platz und Größe
  genau einstellen“ nutzbar.
- **Entfernen** markiert das Dashboard nur, gelöscht wird nichts.

Nur mit dem Recht „Technik sehen“ gibt es die Widgets „Offene Freigaben“, „KI-Verbrauch“, „Server-Zustand“ (steht in keinem
Kern-Standard), „Zustand“ (`kern.zustand`: Statuszeile oder Statuskarte, bei Modulen mit Karten dazu das Band „Verfügbarkeit,
letzte 24 Stunden“, darunter die Kacheln der Wachen) und „Letzte 7 Tage“ (`kern.woche`, das Wochendiagramm).

### Die Übersicht eines Moduls

Ein Modul mit dem Abschnitt `uebersicht:` im `cockpit:`-Block ([Modul-Vertrag](../../../modul-vertrag.md)) bringt ein Widget mit
(`<modul>.uebersicht`): Kartenraster, Bänder und Messwerte.

- **Karten:** sortiert rot → gelb → grün, dann nach Titel, höchstens 24 (die schlimmsten), sonst „+ n weitere“ mit Link aufs Modul.
  Rote und gelbe stehen als volle Karten im Raster, grüne als kleine Chips darunter. Wie viele Spalten das Raster im Widget
  hat, entscheidet dessen Breite (mindestens 18 rem je Karte, sonst keine Obergrenze), nicht die des Fensters. Die festen Stufen
  bis 4 Spalten gelten nur außerhalb eines Widgets.
- **Bänder:** 24 gleitende Stunden je Karte, Status je Stunde der schlimmste Verlaufspunkt, leere Stunden übernehmen
  den zuletzt bekannten Status, der jüngste Eimer zusätzlich den aktuellen Kartenstatus. Ohne lesbaren Verlauf (keine
  Verlaufs-View, Katalog oder Lesen gescheitert) bleiben die Bänder ganz neutral; die Karten erscheinen trotzdem.
  Verfügbarkeit = Anteil grüner unter den belegten Stunden, abgerundet. Das Wochendiagramm zählt je Kalendertag
  (Europe/Berlin, 23/24/25 Stunden) den schlimmsten Status über alle Karten.
- **Diagramme ohne Skript und ohne `style`:** Bänder und Säulen sind serverseitig gerenderte Inline-SVGs
  (`partials/band.eta`, `partials/woche-diagramm.eta`), Lage und Höhe nur als SVG-Attribute, Farbe über Klassen mit
  eigenen Theme-Werten (`band-ok`, `band-warn`, `band-danger`, `danger-hauch`/`-rand`, `warn-hauch`/`-rand`, hell und
  dunkel). Jede Farbe hat ein Wort daneben, jedes Band und das Diagramm eine Textalternative (`<title>`, `aria-label`).

- **Messwerte:** trägt eine Zeile der Modul-View die optionale Spalte `wert` (dazu `einheit`, `wert_max`,
  `wert_warnung`; Verlaufs-View optional `wert`), zeigt die Karte groß den Wert, bei `wert_max` Bezug und Füllbalken
  und statt des Bands eine 24-Std.-Kurve (Fläche + Linie) mit „vor 24 Std. · 80 – 86 % · jetzt". Karten ohne Wert
  bleiben unverändert. Kurve und Balken sind Inline-SVG ohne `style`: Pfade als `d`-Attribut, der Balken mit einer
  Prozentbreite als Attribut (`width="86%"`, ohne `viewBox`, damit die runden Enden rund bleiben), Farbe, Strichstärke
  und Strichelung per Klasse, `vector-effect: non-scaling-stroke` gegen die gedehnte `viewBox`.

Rechnung in `src/module/zeitraster.ts`, `src/module/uebersicht-karten.ts` und `src/module/messwert-kurve.ts` (reine
Funktionen; Skalierung, Pfade mit Lücken, Karte und Kachel teilen den Code), Lesen in
`src/module/uebersicht-lesen.ts`. Getestet in `test/modul-uebersicht-rechnung.test.ts`,
`test/modul-uebersicht-block.test.ts` und `test/modul-uebersicht-datenbank.test.ts`.

## Meldungen

Die Seite `/meldungen` und das Widget „Letzte Meldungen“ zeigen, was sich im Betrieb geändert hat.

- **Eine Meldung ist ein Wechsel:** ein Befund, dessen Status oder Text sich gegenüber dem vorigen derselben Wache
  geändert hat. Eine Wache, die alle fünf Minuten „Alles läuft." meldet, ergibt eine Meldung, nicht hundert.
- **Getrennt je Sicht, in der Abfrage** (`src/status/meldungen-speicher.ts`): Betriebs-Admin und Mitarbeiter lesen nur
  kundensichtbare Befunde, ihren Klartext und den Anzeigenamen — keine Kennung, auch nicht für die Suche; auch der
  Wechsel wird nur unter den sichtbaren bestimmt. Der Betreuer (Recht `rohbefunde_sehen`) liest alle, mit Rohbefund,
  Kennung und der Marke „nur intern".
- **Ohne Skript:** die Filter sind Links, die die Suche mitnehmen; die Suche ist ein GET-Formular, das den Filter behält.
  „Warnung" ist Gelb, „Fehler" Rot, „Info" Grün. Die Suche ist `ILIKE`, `%`, `_` und `\` gelten wörtlich; höchstens 100
  Zeichen. Die Seite zeigt die 50 neuesten, das Widget „Letzte Meldungen“ fünf.
- Alles wird maskiert, nichts verlinkt; `no-store`.

Getestet in `test/status-meldungen.test.ts` (Filter, Anzeige), `test/meldungen-speicher-datenbank.test.ts` (Wechsel,
Trennung, Suche, Filter) und `test/meldungen-datenbank.test.ts` (die Seite je Rolle, mit echten Sitzungen).

## Agenten-Detailseite

Jede Karte unter `/agenten` öffnet `/agenten/<schlüssel>` — der Schlüssel sind die ersten 16 Hex-Zeichen von SHA-256 der
Kennung: die Kundensicht zeigt die Kennung nirgends, auch nicht in einem Link. Ein entfernter Agent bleibt
erreichbar. Reiter als Links (`?bereich=`), ohne Skript:

| Bereich | Was | Wer |
| --- | --- | --- |
| Steckbrief | Kennzahlen (offene Mails, Nachrichten und Fehler der letzten 7 Tage, Kosten des Monats), Grenzen, Zeitplan, Module, Zuletzt | jeder; Kennung, Version und Kosten nur mit `technik_sehen` |
| Chats | Gespräche: mit anderen Agenten (Kanal-Art `agent`, nur lesen), dazu Team-Kanal und **eigener** Assistenten-Kanal, wenn der Agent dort schrieb | Agentenkanäle nur mit `technik_sehen`; fremde Assistenten-Kanäle nie |
| Mails | Zeilen der Module mit `agent: <kennung>` und `posteingang:` | nur Module, die das Konto sieht |
| Protokoll | letzte 30 Tage: Mails, Übernahmen, Nachrichten zwischen Agenten, Befunde seiner Wachen und **gemeldete Ereignisse** (`POST /intern/agenten/ereignis`; `?art=` filtert, bei Ereignissen `?stufe=`) | Sicht der Seite Meldungen, Ereignisse für Kunden nur kundensichtbar im Klartext; **keine Container-Logs** (ADR) |
| Verbrauch | Kosten des Monats, je Tag (30 Tage), je Modell, aus Einsätzen mit `agent` | nur `technik_sehen` |

Die Zuordnung kommt aus Meldungen (Migration 0037): `agent` am Befund (gehört zur Wache), am KI-Verbrauch und an der
Antwort des Koordinators, `agent:` im Modul-Block, und `POST /intern/chat/agenten` für Nachrichten zwischen Agenten
([Agenten-API](../../../agenten-api.md)). Was ein Agent getan hat, meldet er selbst als Ereignis (Migration 0039, höchstens 50 je
Agent und Stunde); der Steckbrief zählt die gemeldeten Fehler der letzten sieben Tage.
