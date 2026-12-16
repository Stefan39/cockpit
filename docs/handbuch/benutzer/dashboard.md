# Dashboard

[Zurück zum Handbuch](../README.md)

> **Seit Cockpit 2.0 (COPI-259)** ist die Startseite `/` Ihr Start-Dashboard aus Widgets: oben weiter die Statuskarte
> und die Kacheln der Wachen (unten beschrieben), darunter „Zu tun" und das Raster. „Letzte Meldungen" (jetzt fünf) und die
> Karten der Module sind Widgets geworden. Wie Sie Dashboards anlegen, ordnen und teilen: [Dashboards](dashboards.md).

## Übersicht (Epic E3, COPI-37)

Die Startseite `/` ist aufgebaut wie im Prototyp (seit COPI-43): oben ein Satz zum Betrieb mit dem Text dazu und bei
Rot oder Gelb „Jetzt ansehen" (zu den Meldungen), darunter je Wache eine kompakte Kachel — Name und „Läuft · vor 4 Min.
geprüft" (Zustand als Farbe **und Wort**: `Läuft`, `Achtung`, `Störung`; Farbe allein ist keine Auskunft) —, ab
1280 px rechts, darunter unten die **drei letzten Meldungen** (siehe „Meldungen"). Die schwerste Farbe steht zuerst,
danach nach Namen. Das Cockpit **übersetzt nichts**: der Text ist der
Klartext, den der Schreiber des Befunds mitgeliefert hat (später der Koordinator, E4). Angesprochen wird mit „Sie".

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
- **Nicht enthalten:** das Kontingent des Prototyps (dafür gibt es bis E4 keine Daten). Den Update-Antrag gibt es in den
  Einstellungen (COPI-40).

Getestet in `test/status-uebersicht.test.ts` (die reinen Funktionen), `test/status-uebersicht-datenbank.test.ts`
(die Abfragen), `test/uebersicht-datenbank.test.ts` (die Seite je Rolle, mit echten Sitzungen), dazu
`test/layout.test.ts` und `test/kontrast.test.ts` (Vorlagen und Farbpaare).

### Dashboard aus Modul-Karten (COPI-81)

> **Seit COPI-259** ist die Übersicht eines Moduls ein Widget (`<modul>.uebersicht`), das auf einem Dashboard steht. Das
> Kartenraster, die Bänder und die Messwerte unten gelten dort unverändert. Zustandsband, die vier Kennzahlen, das
> Wochendiagramm und „Alle Wachen · nur Betreuer" gibt es auf `/` nicht mehr: die Statuskarte steht oben, die Wachen des
> Betreuers zeigt das Widget „Zustand“ (`kern.zustand`: Statuszeile oder Statuskarte, bei Modulen mit Karten dazu das
> Band „Verfügbarkeit, letzte 24 Stunden“, darunter die Kacheln der Wachen). Das Wochendiagramm ist das Widget „Letzte 7
> Tage“ (`kern.woche`). Beide sehen nur Konten mit dem Recht „Technik sehen“; Kunden-Konten sehen im Widget „Zustand“ nur
> die Kundensicht. „Server-Zustand“ bleibt im Katalog, steht aber in keinem Kern-Standard mehr.

Sieht ein Zugang mindestens ein aktives Modul mit dem Abschnitt `uebersicht:` im `cockpit:`-Block (Vertrag:
`docs/modul-vertrag.md`; dieselbe Sichtbarkeit wie die Modulseiten), wurde `/` bis COPI-259 ein Dashboard. Ohne ein
solches Modul blieb die Seite genau wie oben beschrieben.

- **Aufbau:** „Stand: heute, 10:02", das **Zustandsband** (die Statuskarte mit `band`: „1 Störung, 1 Hinweis" oder
  „Alles in Ordnung", die Kurztexte der roten und gelben Karten, „Jetzt ansehen" zur schlimmsten Karte bzw. — wenn
  mehrere gleich schlimm sind — zu ihrem Modul), **vier Kennzahlen** (Dienste in Ordnung, Verfügbarkeit 24 Std.,
  Offene Punkte, Letzte Prüfung), je Modul ein **Kartenraster** (1/2/3/4 Spalten ab mobil/md/lg/xl, rot → gelb →
  grün, höchstens 24 Karten, sonst „+ n weitere"), darunter **Zustand der letzten 7 Tage** (2/3) und „Letzte
  Meldungen" (1/3). Die Wachen-Kacheln sieht dann **nur noch der Betreuer** („Alle Wachen · nur Betreuer").
- **Bänder:** 24 gleitende Stunden je Karte, Status je Stunde der schlimmste Verlaufspunkt, leere Stunden übernehmen
  den zuletzt bekannten Status, der jüngste Eimer zusätzlich den aktuellen Kartenstatus. Ohne lesbaren Verlauf (keine
  Verlaufs-View, Katalog oder Lesen gescheitert) bleiben die Bänder ganz neutral; die Karten erscheinen trotzdem.
  Verfügbarkeit = Anteil grüner unter den belegten Stunden, abgerundet. Das Wochendiagramm zählt je Kalendertag
  (Europe/Berlin, 23/24/25 Stunden) den schlimmsten Status über alle Karten.
- **Diagramme ohne Skript und ohne `style`:** Bänder und Säulen sind serverseitig gerenderte Inline-SVGs
  (`partials/band.eta`, `partials/woche-diagramm.eta`), Lage und Höhe nur als SVG-Attribute, Farbe über Klassen mit
  eigenen Theme-Werten (`band-ok`, `band-warn`, `band-danger`, `danger-hauch`/`-rand`, `warn-hauch`/`-rand`, hell und
  dunkel). Jede Farbe hat ein Wort daneben, jedes Band und das Diagramm eine Textalternative (`<title>`, `aria-label`).

- **Messwerte (COPI-83):** trägt eine Zeile der Modul-View die optionale Spalte `wert` (dazu `einheit`, `wert_max`,
  `wert_warnung`; Verlaufs-View optional `wert`), zeigt die Karte groß den Wert, bei `wert_max` Bezug und Füllbalken
  und statt des Bands eine 24-Std.-Kurve (Fläche + Linie) mit „vor 24 Std. · 80 – 86 % · jetzt". Karten ohne Wert
  bleiben unverändert. Kurve und Balken sind Inline-SVG ohne `style`: Pfade als `d`-Attribut, der Balken mit einer
  Prozentbreite als Attribut (`width="86%"`, ohne `viewBox`, damit die runden Enden rund bleiben), Farbe, Strichstärke
  und Strichelung per Klasse, `vector-effect: non-scaling-stroke` gegen die gedehnte `viewBox`.

Rechnung in `src/module/zeitraster.ts`, `src/module/uebersicht-karten.ts` und `src/module/messwert-kurve.ts` (reine
Funktionen; Skalierung, Pfade mit Lücken, Karte und Kachel teilen den Code), Lesen in
`src/module/uebersicht-lesen.ts`. Getestet in `test/modul-uebersicht-rechnung.test.ts`,
`test/modul-uebersicht-block.test.ts` und `test/modul-uebersicht-datenbank.test.ts`.
