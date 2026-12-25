# Modul-Vertrag des Cockpits — der `cockpit:`-Block

Stand: COPI-260 (Beauftragen, Abschnitt `auftraege`; Filter in Modullisten, Feld `filter`), 24.12.2026; davor COPI-272 (Vergleichstabelle bei Kennzahlen), 22.12.2026; davor COPI-271 (Trichter bei Kennzahlen), 22.12.2026; davor COPI-265 (Quoten und verborgene Spalten bei Kennzahlen), 22.12.2026; davor COPI-137 (`euro` in Liste+Detail), 09.10.2026; davor COPI-134 (`art`, Betreuer-Zugriff), 09.10.2026; davor COPI-131 (`formatierung: einfach`, Liste neueste zuerst), 09.10.2026; davor COPI-103 (Format `langtext`), 01.10.2026; davor COPI-107 (Fachmigrationen, Feld `fach`); davor COPI-98 (Ansichtstyp Kennzahlen), 30.09.2026; davor COPI-85 (Übernahme-Sperre), 28.09.2026; davor COPI-83 (Messwerte und Kurven); davor COPI-82 (Kacheln der Modulseite), Grundlage COPI-81 (Karten auf der Übersicht) und COPI-79. Grundlage für den optionalen `cockpit:`-Block in den
Agent-Blueprints im Repo `agent-blueprints` (dort eigene PRs, Schema `schema/agent.schema.json`). Dieses Dokument
soll genügen, um ein Fachmodul als Modulseite anzubinden, ohne in den Code des Cockpits zu sehen. Weicht der Code
davon ab, ist das ein Fehler — im Code oder hier.

Architektur: Betriebs-Cockpit (Architektur-Vorschlag),
Abschnitte 5 und 13.1 — „Modulseiten sind deklariert, nicht programmiert".

## Worum es geht

Ein Fachmodul bekommt eine Seite im Cockpit, ohne dass im Cockpit-Image eine Zeile Code dazukommt. Der Vertrag hat
genau zwei Teile:

| Teil | Wer liefert | Wo es lebt |
| --- | --- | --- |
| **Eine SQL-View** `cockpit.v_modul_<name>` mit festen Pflichtspalten | das Fachmodul (bzw. wer es aufsetzt) | in der Datenbank der Instanz, Schema `cockpit` |
| **Ein `cockpit:`-Block** (YAML): Kennung, Menüname, Ansichtstyp, View, Spalten, Rollen | die Agent-Blueprint-YAML | in der Registry `cockpit.modul`, eingespielt per Server-Kommando |

Das Cockpit liest die View **nur**, schreibt nie hinein und führt nichts aus. Die Registry lebt in der Datenbank,
nicht im Image: ein neues oder geändertes Modul wirkt sofort, ohne Image-Wechsel und ohne Neustart.

## Der Block

```yaml
cockpit:
  kennung: server-zustand
  menuename: "Server & Dienste"
  ansicht: liste-detail
  view: v_modul_server_zustand
  spalten:
    - { name: titel, label: "Bereich" }
    - { name: status, label: "Status" }
    - { name: text, label: "Meldung" }
    - { name: aktualisiert_am, label: "Zuletzt gemeldet", format: zeitpunkt }
  rollen: [betreuer, betriebs_admin]
  eingriffe: []
```

Alle Felder sind Pflicht — bis auf `darstellung` (Standard `liste`, siehe „Darstellung der Modulseite" unten), den
Abschnitt `uebersicht:` (siehe „Karten auf der Übersicht") und die in der Tabelle als optional markierten; ein **unbekanntes Feld** wird abgelehnt (ein Tippfehler soll auffallen, nicht still
ignoriert werden).

| Feld | Regel | Bedeutung |
| --- | --- | --- |
| `kennung` | `^[a-z0-9][a-z0-9-]{0,62}$` — Kleinbuchstaben, Ziffern, Bindestrich; kein `_`, kein `.` | Name des Moduls in der Adresse (`/module/<kennung>`) und in der Registry. Bleibt über alle Versionen gleich. |
| `menuename` | 1–40 Zeichen | So heißt das Modul in der Oberfläche, in Betriebssprache („Buchungen", nicht „booking-sync"). |
| `ansicht` | einer von `liste-detail`, `verlauf`, `belegung`, `aufgaben`, `kennzahlen` | Ansichtstyp. **Umgesetzt sind `liste-detail` und `kennzahlen`** (siehe „Ansichtstyp Kennzahlen" unten — dort gelten eigene Regeln für `spalten` und die View); die anderen drei sind gültiges YAML, werden aber mit „noch nicht umgesetzt" abgelehnt. |
| `view` | `^v_modul_[a-z0-9_]{1,55}$`, **ohne** Schema-Präfix | Name der View im Schema `cockpit`. Das Präfix `v_modul_` ist Pflicht: es trennt Modul-Views sichtbar von den Tabellen des Cockpits. |
| `spalten` | mindestens eine; je Spalte `name` (`^[a-z_][a-z0-9_]{0,62}$`), `label` (1–80 Zeichen), `format` optional | Die Felder der Detailseite, in dieser Reihenfolge, mit diesem Label. |
| `spalten[].format` | `text` (Standard), `zeitpunkt`, `zahl`, `euro`, `langtext`, `link` | `zeitpunkt`: Uhrzeit Europe/Berlin, bei einem anderen Tag mit Datum davor; `zahl`: deutsche Schreibweise (`5.000`, `0,5`); `euro` (seit COPI-137 auch in Liste+Detail, ab Cockpit v0.23.0): Betrag „12.345,60 €“; `langtext` (COPI-103): langer Fremdtext, siehe „Langtext“ unten; `link` (COPI-91): URL als Link, siehe „Link“ unten; `NULL` zeigt sich immer als „—“. |
| `spalten[].domains` | Bei `link` Pflicht (oder `domains_aus`), sonst verboten; 1–20 Hosts | Wohin ein Link führen darf (siehe „Link" unten). Ab Cockpit v0.17.0. |
| `spalten[].domains_aus` | nur bei `link`, statt `domains`; nur mit Modul-Manifest | Kennung einer Text-Einstellung, aus der die Hosts kommen (`modul-manifest.md`, „`domains_aus`“). Ab Cockpit 2.10. |
| `spalten[].gekuerzt` | nur bei `langtext`; `{ spalte, hinweis }` | Eine Spalte der View, die „gekürzt“ meldet (`true`), und der Satz (1–160 Zeichen), den die Seite dann unter dem Text zeigt. |
| `spalten[].formatierung` | nur bei `langtext`; nur `einfach` (COPI-131) | Den Langtext mit einfacher Formatierung zeigen, siehe „Langtext“ unten. Ab Cockpit v0.22.0. |
| `art` | optional; `fach` (Standard) oder `betrieb` (COPI-134) | `fach`: Fachdaten des Kunden — der Betreuer sieht das Modul nur, wenn der Betriebs-Admin es freigibt (Handbuch „Betreuer-Zugriff auf Fachmodule"). `betrieb`: technisches Modul ohne Fachdaten (Server-Zustand, KI-Verbrauch), das der Betreuer immer sieht. Ab Cockpit v0.23.0. |
| `rollen` | mindestens eine von `betreuer`, `betriebs_admin`, `betrieb_mitarbeiter` | Welche Kundenrollen das Modul sehen. Ein Fachmodul braucht mindestens `betriebs_admin` oder `betrieb_mitarbeiter`, sonst lehnt das Einspielen es ab (ab v0.23.0); `betreuer` gilt nur bei `art: betrieb`. |
| `eingriffe` | Liste von Namen aus `uebernehmen`, `antwort_freigeben`, `entscheiden`, `erfassen`, `beauftragen` | Was ein Mensch tun kann (siehe „Übernahme", „Antwort freigeben", „Entscheiden", „Erfassen" und „Beauftragen" unten); jeder andere Name wird mit „noch nicht umgesetzt" abgelehnt. `antwort_freigeben` braucht den Abschnitt `freigabe:`, `entscheiden` den Abschnitt `entscheidung:`, `erfassen` den Abschnitt `erfassen:` (ab Cockpit 2.1), `beauftragen` den Abschnitt `auftraege:` (ab Cockpit 2.6). |
| `darstellung` | optional; `liste` (Standard) oder `kacheln`; nur bei `ansicht: liste-detail` | Wie `GET /module/<kennung>` die Zeilen zeigt (siehe unten). Ohne Angabe genau das bisherige Verhalten. |
| `filter` | optional; 1–4 verschiedene Namen aus `spalten` mit Format `text` oder ohne; nur bei `ansicht: liste-detail` | Spalten, nach denen die Liste gefiltert werden kann (siehe „Filter“ unten); ab Cockpit 2.6, im Manifest `kern: ">=2.6.0"` angeben. |
| `fach` | optional; `{ schema, mindestens }` | Die Fachmigrationen, die der Block mindestens braucht (siehe „Fachmigrationen" unten). Ohne Angabe keine Prüfung. |
| `agent` | optional; Kennung wie im Inventar (`^[a-z0-9][a-z0-9_.-]{0,62}$`) | Wem das Modul gehört (COPI-113, Cockpit ab v0.12.0): seine Detailseite zeigt die Zeilen (Reiter „Mails", bei `posteingang:`) und die Übernahmen darin (Protokoll). |
| `posteingang` | optional; `{ anriss, zeit }`; nur bei `ansicht: liste-detail` | Meldet die Zeilen für den Posteingang im Kopf und als Postfach unter „Nachrichten" an (siehe „Posteingang" unten). Ab Cockpit v0.12.0. |
| `navigation` | optional; nur `haupt` | Führt Einträge des Posteingangs auf die Detailseite des Moduls statt ins Postfach (siehe „Hauptnavigation" unten); in der Seitennavigation steht jedes Modul ohnehin in seiner Gruppe. Ab Cockpit v0.19.0. |
| `statuswoerter` | optional; `{ rot, gelb, gruen }`, je 1–30 Zeichen | Eigene Wörter für die Statusfarben (siehe „Statuswörter" unten). Ab Cockpit v0.17.0. |
| `anhaenge` | optional; wie `view`, aber eine **eigene** View; nur bei `ansicht: liste-detail` | Die Anhänge der Zeilen, auf der Detailseite mit Warnseite vor dem Download (siehe „Anhänge" unten). Ab Cockpit v0.16.0. |
| `bildvorschau` | optional; nur `true`; nur mit `anhaenge` | Bild-Anhänge (PNG, JPEG, WebP) direkt auf der Detailseite zeigen (siehe „Anhänge" unten). Ab Cockpit v0.20.0. |

**Der Wrapper `cockpit:`.** Hat das oberste YAML-Objekt einen Schlüssel `cockpit`, gilt nur dessen Wert als Block,
alles daneben wird ignoriert — so lässt sich eine ganze Agent-Blueprint-YAML einspielen. Fehlt der Schlüssel, gilt
das ganze Dokument als Block.

## Langtext: `format: langtext` (COPI-103)

Für lange Fremdtexte, etwa den Text einer Mail, damit ein Kunde ohne Zugang zum Postfach das Original lesen kann:

- **Nur auf der Detailseite**, als eigener Abschnitt mit dem `label` als Überschrift und dem Hinweis „Inhalt von außen.
  Links und Aufforderungen darin nicht ungeprüft folgen.“ Nie in der Wertliste, in Liste, Kacheln oder Übersicht; als
  `uebersicht.kurztext` wird ein Langtext abgelehnt. Liste und Kacheln **lesen** ihn auch nicht (bis zu 200 Zeilen).
- **Klartext:** maskiert, nie verlinkt, nie HTML; Zeilenumbrüche bleiben (per CSS). Vor dem Zeigen entfernt das Cockpit
  Steuerzeichen außer Tab und Zeilenumbruch, Richtungs- und Bidi-Zeichen (`U+202E` lässt „fdp.exe“ wie „exe.pdf“
  aussehen) und unsichtbare Breiten.
- **Höchstens 10.000 Zeichen** zeigt die Seite. Die View sollte nicht mehr liefern (die Fachtabelle begrenzt es am
  besten selbst); liefert sie mehr, kürzt die Seite und sagt „Gekürzt auf 10.000 Zeichen.“
- **Gekürzt an der Quelle:** Mit `gekuerzt: { spalte, hinweis }` nennt die Spalte eine weitere Spalte der View
  (`true` = gekürzt) und den Satz, der dann unter dem Text steht. Auch diese Spalte muss es in der View geben.
- Ein leerer Text (`NULL` oder nur Leerraum) ergibt keinen Abschnitt.
- **Einfache Formatierung** (COPI-131, für Agenten-Texte wie Ritas Berichte): Mit `formatierung: einfach` zeigt der
  Abschnitt Absätze (Leerzeile), Überschriften (`## `, `### `), Listen (Zeilen mit `* ` oder `- `), **fett** (`**x**`,
  `__x__`) und *kursiv* (`*x*`, `_x_`), beides nie über eine Zeile hinaus; ein Unterstrich zählt nur an Wortgrenzen
  (`snake_case` bleibt), ein offener Marker bleibt Text. Sonst nichts: kein HTML, keine Links, keine Bilder, jeder Text
  maskiert. Ohne das Feld bleibt der Langtext Klartext (etwa Mails). Ein Entwurf (`entscheidung.entwurf.format:
  einfach`) bekommt fett und kursiv bewusst nicht: ein `**` im Post soll sichtbar bleiben.

```yaml
    - name: text
      label: "Nachricht"
      format: langtext
      gekuerzt: { spalte: text_gekuerzt, hinweis: "Gekürzt auf 10.000 Zeichen. Der vollständige Text liegt im Postfach." }
```

## Link: `format: link` (COPI-91)

Eine Spalte mit einer URL (etwa die Ausschreibung eines Projekts oder ein Lead im Admin-Bereich eines Lead-Systems) wird auf der
Detailseite zum Link nach außen — **die einzige Ausnahme** von „Moduldaten nie verlinken" (Entscheidung Stefan,
06.10.2026). Deshalb ist die Liste der erlaubten Domains Pflicht — fest in `domains` oder, nur mit Modul-Manifest, aus einer
Einstellung mit `domains_aus` (ab Cockpit 2.10, `modul-manifest.md`):

```yaml
    - { name: url, label: "Ausschreibung", format: link, domains: [portal-a.example.com, portal-b.example.org] }
```

- Verlinkt wird nur `https`, ohne Zugangsdaten und ohne Port, und nur, wenn der Host einer der `domains` ist (genau
  oder als Subdomain: `portal-a.example.com` erlaubt `www.portal-a.example.com`, nicht `portal-a.example.com.evil.example`).
- Der Linktext ist der Host ohne `www.`, nie die ganze URL; der Link öffnet mit `noopener noreferrer` in einem neuen Tab.
- Alles andere bleibt Text. In Kacheln steht nur der Host. Als `kurztext` einer Übersichtskarte und als `anriss` im
  Posteingang ist ein Link nicht erlaubt.

## Statuswörter: `statuswoerter` (optional, COPI-91)

Die drei Farben der Pflichtspalte `status` heißen überall „Störung", „Achtung" und „Läuft". Ein Modul, für das das nicht
passt, nennt eigene Wörter — die Farbe bleibt:

```yaml
  statuswoerter: { gelb: "Offen", gruen: "Beworben" }
```

Je Farbe 1–30 Zeichen, nicht genannte Farben behalten ihr Wort. Gilt in Liste, Detailseite, Kacheln, Übersicht und
Postfach. Ein Wert außerhalb der drei Farben (etwa `Passt nicht`) zeigt weiterhin sich selbst mit neutralem Punkt.

## Darstellung der Modulseite: `darstellung` (optional, COPI-82)

`GET /module/<kennung>` zeigt die Zeilen der Modul-View standardmäßig als Liste (`darstellung: liste` oder ganz
ohne das Feld — beides ist gleich). Mit `darstellung: kacheln` zeigt dieselbe Adresse stattdessen ein Kartenraster,
sortiert wie die Liste (rot → gelb → grün, darin das zuletzt Geänderte zuerst):

- **Kopf der Kachel:** Kürzel, `titel` und die Pflichtspalte `status` als Punkt + Wort.
- **Felder der Kachel:** die in `spalten` deklarierten Spalten **außer** `titel`, `status` und `aktualisiert_am` —
  die stehen schon im Kopf bzw. der Fußzeile. Formatiert wie auf der Detailseite (`spalten[].format`).
- **„Letzte 7 Tage":** ein Band aus derselben Verlaufs-View wie das Dashboard der Übersicht (`uebersicht.verlauf`,
  siehe unten) — 28 Sechs-Stunden-Eimer statt der 24 Ein-Stunden-Eimer des Dashboards, dieselbe Rechnung. **Ohne**
  `uebersicht.verlauf` (oder scheitert ihre Katalogprüfung bzw. das Lesen) entfällt der ganze Block; anders als im
  Dashboard gibt es auf der Modulseite kein neutrales Band ohne Daten.
- **Fußzeile:** `aktualisiert_am`, formatiert wie überall im Cockpit, und ein Verweis auf die Detailseite (die ganze
  Kachel ist bereits der Link).
- **Filter ohne Skript:** `?status=gruen|gelb|rot` an derselben Adresse, serverseitig gefiltert; ein Chip „Alle"
  und je Zustand einer, jeweils mit der Anzahl **aller** Zeilen (nicht nur der gerade gezeigten).

Die Detailseite (`GET /module/<kennung>/<id>`) ändert `darstellung` nicht: sie zeigt unverändert alle deklarierten
Spalten mit Label (siehe unten), am Desktop weiterhin mit der kompakten Liste links.

## Filter: `filter` (optional, COPI-260)

```yaml
  filter: [kanal, status]
```

Über der Liste (bzw. den Kacheln) steht dann ein Formular ohne Skript mit einem Auswahlfeld je Spalte (Beschriftung aus
`label`), dem Knopf „Filtern“ und, wenn gefiltert ist, „Filter aufheben“. Ab Cockpit 2.6; `kern: ">=2.6.0"` angeben.

- **Erlaubt** sind 1–4 verschiedene, in `spalten` deklarierte Spalten mit Format `text` oder ohne Format — auch die
  Pflichtspalte `status`, wenn sie dort steht (angezeigt mit ihrem Statuswort, verglichen wird `gruen`/`gelb`/`rot`).
- **Adresse:** `?f_<spalte>=<wert>`, mehrere gelten mit UND. `-` heißt „ohne Wert“ (`NULL`). Ein leerer oder mehrfach
  angegebener Parameter und eine nicht genannte Spalte werden übergangen.
- **Vergleich:** genau der Text der View-Spalte. Ein unbekannter oder mehr als 200 Zeichen langer Wert trifft nichts —
  die Seite zeigt „Keine passenden Einträge“, keinen Fehler.
- **Vor dem Limit** von 200 Zeilen: gefiltert wird in der Abfrage.
- **Auswahlwerte:** je Spalte höchstens 100 verschiedene aus der ganzen View, alphabetisch, „ohne Wert“ zuerst. Leere
  Texte, ein wörtliches `-` und Werte über 200 Zeichen stehen nicht zur Wahl. Die View sollte dafür schnell genug sein:
  es gilt dieselbe Zeitgrenze von zwei Sekunden.
- **Links** zu Detailseiten und zurück behalten den Filter. Die linke Liste der Detailseite ist gefiltert; die
  geöffnete Zeile erscheint rechts auch dann, wenn sie nicht passt. Nach einer Aktion (etwa „Übernehmen“) steht die
  Seite wieder ohne Filter.
- **Mit `darstellung: kacheln`** gelten Filter und Status-Chips (`?status=`) nebeneinander; die Zahlen der Chips zählen
  die gefilterten Zeilen.
- Übersicht und Posteingang sind vom Filter unberührt.

## Die View

### Pflichtspalten (Ansichtstyp `liste-detail`)

| Spalte | Postgres-Typ (genau dieser) | Bedeutung |
| --- | --- | --- |
| `id` | `text` | Eindeutig je Zeile, stabil über die Zeit; steht in der Adresse der Detailseite (`/module/<kennung>/<id>`). Die `id` `erfassen` ist reserviert: `/module/<kennung>/erfassen` ist das Formular des Eingriffs `erfassen`, eine Zeile mit dieser `id` hat keine erreichbare Detailseite (ab Cockpit 2.1). Bei Modulen mit Code gilt das auch für die `id` `seiten` ([Modulcode](modul-code.md)). |
| `titel` | `text` | Zeilentext der Liste und Überschrift der Detailseite. |
| `status` | `text` | `gruen`, `gelb` oder `rot` — gezeigt als Punkt und Wort („Läuft", „Achtung", „Störung"). |
| `aktualisiert_am` | `timestamp with time zone` | Stand der Zeile, formatiert wie jeder Zeitpunkt im Cockpit. |

Der Typ wird **genau** geprüft: `varchar`, `integer` oder `timestamp` ohne Zeitzone werden abgelehnt. Im Zweifel in
der View casten (`kennung::text AS id`, `gemeldet_am::timestamptz AS aktualisiert_am`).

Ein `status` außerhalb von `gruen`/`gelb`/`rot` bringt die Seite nicht zum Scheitern — die Zeile zeigt dann einen
neutralen Punkt und den Wert selbst. Das ist ein Fehler in der View, kein erlaubter vierter Zustand.

### Optionale Spalte: Marke (COPI-91)

| Spalte | Postgres-Typ (genau dieser) | Bedeutung |
| --- | --- | --- |
| `marke` | `text` | Eine kurze Marke neben der Zeit in der Liste, etwa „Grenzfall" (höchstens 40 Zeichen, maskiert). `NULL` oder leer: keine. |

### Optionale Spalten: Messwert (COPI-83)

| Spalte | Postgres-Typ (genau dieser) | Bedeutung |
| --- | --- | --- |
| `wert` | `numeric` | Der aktuelle Messwert der Zeile („86"). Ohne diese Spalte — oder mit `NULL` — zeigt die Zeile keinen Wert, genau wie bisher. |
| `einheit` | `text` | Einheit zum Wert: `%`, `ms`, `Tage`, `von 5`. Gezeigt mit Leerzeichen („86 %"), immer maskiert. |
| `wert_max` | `numeric` | Obergrenze (> 0): ergibt auf der Karte den Füllbalken und „von 100 %". Beginnt die Einheit mit „von ", entfällt der Bezug („5 von 5"). |
| `wert_warnung` | `numeric` | Warnschwelle: ergibt auf der Kachel die gestrichelte Warnlinie der Kurve. |

Die Spalten dürfen fehlen, einzeln oder alle. **Sind sie da, wird ihr Typ genau geprüft** — beim Einspielen und vor
jedem Lesen, wie bei den Pflichtspalten: `wert text` oder `einheit integer` lässt `modul-einspielen` scheitern bzw.
die Seite den neutralen Hinweis zeigen. Im Zweifel casten (`(b.messwert ->> 'wert')::numeric AS wert`). Für
Kundenrollen gilt dieselbe Regel wie für Texte: **nur Messwerte aus kundensichtbaren Befunden** (bzw. aus Daten,
die der Kunde sehen darf) — das Cockpit kann nicht erkennen, woher eine Zahl stammt.

Weitere Spalten sind erlaubt; gezeigt wird nur, was in `spalten` deklariert ist. Die Pflichtspalten müssen dort nicht
stehen — `status` erscheint auf der Detailseite immer (fehlt er in `spalten`, vorangestellt mit dem Label „Status").

### Regeln für die View

- **Im Schema `cockpit`** (bei einem installierten Modul im Schema des Moduls, siehe unten), und es muss wirklich eine View sein
  (keine Tabelle, keine Materialized View).
- **Kein `text_intern` für Kundenrollen.** Ist irgendeine andere Rolle als `betreuer` freigegeben, darf die View die
  Spalte `text_intern` nicht verwenden — Rohbefunde des Admin-Agenten gehen nie an den Kunden (ADR). Kundensichtbar
  ist nur `text_kunde` bei `kundensichtbar = true`.
- **Für Kundenrollen direkt auf Tabellen**, nicht auf einer anderen View: sonst ließe sich `text_intern` hinter einer
  Zwischen-View (`SELECT text_intern AS harmlos …`) verstecken. Eine View nur für `betreuer` darf auf Views aufbauen.
- **Schnell genug.** Das Cockpit liest in einer eigenen, lesenden Transaktion mit **2 Sekunden** Timeout; eine
  langsamere View zeigt „Dieses Modul ist gerade nicht verfügbar."
- **Nie mehr als 200 Zeilen sichtbar.** Die Liste zeigt höchstens 200 Zeilen, sortiert nach Status (rot, gelb,
  grün, unbekannt), darin nach `aktualisiert_am` absteigend (COPI-131), bei Gleichstand nach `titel`. Blättern gibt es noch nicht; eine View, die mehr liefert, sollte selbst
  filtern (z. B. nur offene Vorgänge).
- **Eigentümer ist die Rolle `cockpit`** (die aus `DATABASE_URL`, `docs/installation.md` Abschnitt 2). Postgres prüft
  die Rechte einer View mit den Rechten ihres Eigentümers: die Rolle `cockpit` braucht deshalb `SELECT` auf jede
  Fachtabelle, aus der die View liest — und auf nichts sonst. Die View legt der Einrichter an, nie das Cockpit.
- **Dieselbe Datenbank.** Eine View kann nur lesen, was in der Datenbank des Cockpits liegt (siehe
  `docs/installation.md`, „Welche Datenbank?").

Die View wird **nicht nur beim Einspielen** geprüft, sondern **vor jedem Lesen erneut**: eine View, die nachträglich per
`CREATE OR REPLACE VIEW` gegen den Vertrag verändert wurde, zeigt keine Daten mehr, sondern den neutralen Hinweis. Der
Grund steht im Log des Cockpits (`docker compose logs cockpit`), nie auf der Seite.

### Welche Rolle die View liest (COPI-261)

Eine Funktion in einer View läuft mit den Rechten der Rolle, die die View **liest**, nicht mit denen ihres Eigentümers.
Deshalb liest das Cockpit nicht jede View mit derselben Rolle:

| Modul | Schema der Views | Gelesen mit |
| --- | --- | --- |
| mit `modul-einspielen` eingespielt (`cockpit.modul.view_schema` leer) | `cockpit` | Rolle des Cockpits (`DATABASE_URL`), wie bisher |
| als Paket installiert (`view_schema` gesetzt) | Schema des Moduls | nur Leserolle (`COCKPIT_LESER_URL`) |

Für ein installiertes Modul heißt das:

- Die Leserolle braucht `USAGE` auf dem Schema des Moduls und `SELECT` auf seinen Views. Im Schema `cockpit` darf sie
  nichts lesen: greift eine View oder ihre Funktion dorthin, zeigt die Seite „Dieses Modul ist gerade nicht verfügbar."
- Ohne `COCKPIT_LESER_URL` oder ohne Verbindung der Leserolle zeigen alle Seiten des Moduls denselben Hinweis. Nach einem
  Fehlschlag versucht es das Cockpit erst nach 5 Sekunden wieder, damit sich Wartezeiten nicht addieren.
- Bevor das Cockpit das erste Mal liest, prüft es, dass die Leserolle im Schema `cockpit` nichts darf; solange die Prüfung
  nicht gelang, bleibt das Modul nicht verfügbar.
- Eine Abfrage läuft höchstens 2 Sekunden (Inhalt eines Anhangs: 10). Danach beendet das Cockpit die Verbindung, auch wenn
  eine Funktion den Abbruch abfängt.
- Das Schema des Moduls ist ein eigenes: `cockpit`, `public`, `information_schema` und Namen mit `pg_` am Anfang lehnt die
  Datenbank ab.
- `modul-einspielen` lehnt die Kennung eines installierten Moduls ab, ebenso `fach` mit dessen Schema.

Für alle Module gilt: Das Cockpit verbindet eine Modul-View nie mit eigenen Tabellen. Posteingang, Benachrichtigungen und
offene Freigaben lesen erst die View, dann den eigenen Stand (gelesen, freigegeben, übernommen). In diesen Abgleich
gehen höchstens die **5.000** jüngsten neuen Zeilen bzw. ungesendeten Entwürfe eines Moduls; darüber steht eine Warnung im
Log, und die Zahl der ungelesenen Zeilen endet dort.

Ein durchgespieltes Beispiel: [`docs/beispiele/v_modul_server_zustand.sql`](beispiele/v_modul_server_zustand.sql)
und [`docs/beispiele/server-zustand.cockpit.yaml`](beispiele/server-zustand.cockpit.yaml).

## Übernahme: `eingriffe: [uebernehmen]` (COPI-85)

Mit `eingriffe: [uebernehmen]` kann ein Mensch einen **Vorgang** übernehmen — eine Zeile der Modul-View, also
(`kennung`, `id`). Solange er übernommen ist, antworten die Agenten dort nicht (sie fragen vor jedem Senden
`GET /intern/vorgaenge/sperre` ab, Pflichtregel in [`agenten-api.md`](agenten-api.md)). Entscheidungen Stefan, 28.09.2026:

- **Wer übernimmt:** jede Rolle, die das Modul sieht (`rollen`, der Betreuer immer). **Zurückgeben:** wer übernommen
  hat, dazu Betriebs-Admin und Betreuer immer; ein anderer Mitarbeiter nicht.
- **Wirkt sofort**, kein Antrag über die Freigabekette; **kein automatischer Ablauf**; der Gast merkt nichts.
- **Oberfläche:** auf der Detailseite der Knopf „Übernehmen" mit Hinweis, danach ein Band „Von <Name> übernommen seit
  <Zeit>" mit „Zurückgeben"; in Liste, Kacheln und Dashboard-Karten die Marke „übernommen · <Vorname>".
- **Protokoll:** `vorgang_uebernommen`, `vorgang_zurueckgegeben`.

**Was das Fachmodul dafür liefern muss:** nichts weiter als eine stabile `id` (Pflichtspalte, sie ist schon da). Die
Sperre gilt für genau diese `id`; ändert die View die `id` eines Vorgangs, ist es für das Cockpit ein anderer Vorgang.
Die Agenten des Moduls brauchen einen Zugang mit dem Recht `vorgang_lesen` und müssen die Pflichtregel befolgen — sonst
ist die Übernahme nur eine Anzeige.

```yaml
  eingriffe: [uebernehmen]
```

## Antwort freigeben: `eingriffe: [antwort_freigeben]` und `freigabe:` (COPI-90)

Schreibt der Agent eines Moduls Antworten nach außen (etwa Mails), sendet er erst nach einer Freigabe im Cockpit. Der
Block nennt dafür die Spalten der View, die die **jüngste Fassung** des Entwurfs tragen — sie stehen **nicht** in
`spalten`, erscheinen nur in der Entwurfskarte der Detailseite und werden beim Einspielen und vor jedem Lesen geprüft:

```yaml
  eingriffe: [uebernehmen, antwort_freigeben]
  freigabe: { entwurf: entwurf, fassung: entwurf_fassung, empfaenger: entwurf_an, betreff: entwurf_betreff, gesendet_am: gesendet_am }
```

| Feld | Typ in der View | Bedeutung |
| --- | --- | --- |
| `entwurf` | `text` | der Text, genau wie er gesendet wird |
| `fassung` | `integer` | Nummer der Fassung (1, 2, …); ein geänderter Entwurf ist eine neue Fassung |
| `empfaenger`, `betreff` | `text`, optional | in der Karte über dem Text |
| `gesendet_am` | `timestamptz`, optional | wann diese Fassung gesendet wurde — dann zeigt die Karte den Nachweis |

- **Ablauf:** „Freigeben" → Rückfrage → Freigabe der Fassung mit SHA-256 ihres Texts (`cockpit.freigabe`, Migration
  0038). Bis zum Versand lässt sie sich zurückziehen (wer freigegeben hat, Betriebs-Admin, Betreuer). Ist der Vorgang
  übernommen, gibt es kein Freigeben. Offene Freigaben stehen als Aufgabe oben im Posteingang.
- **Wer:** jede Rolle, die das Modul sieht. **Protokoll:** `antwort_freigegeben`, `freigabe_zurueckgezogen`.
- **Was der Agent tun muss:** Pflichtregel in [`agenten-api.md`](agenten-api.md) („Antwort freigeben").
- Eine Zeile ohne Entwurf (`entwurf` NULL) zeigt keine Karte.

## Anhänge: `anhaenge:` (optional, COPI-110)

Liefert ein Modul Dateien mit (etwa die Anhänge eingegangener Mails), nennt der Block dafür eine zweite View. Die
Detailseite zeigt die Anhänge der Zeile unter den Langtexten; heruntergeladen wird nur über eine Warnseite mit
Bestätigung (Entscheidungen Stefan, 01.10. und 06.10.2026).

```yaml
  anhaenge: v_modul_kommunikation_anhaenge
```

| Spalte | Typ | Pflicht | Bedeutung |
| --- | --- | --- | --- |
| `id` | `text` | ja | Kennung des Anhangs, stabil (sie steht in der Adresse der Warnseite) |
| `vorgang_id` | `text` | ja | die `id` der Zeile in der Modul-View |
| `dateiname` | `text` | ja | Name laut Absender — Fremdtext; das Cockpit bereinigt ihn (Bidi-, Steuer-, Pfadzeichen) |
| `groesse` | `numeric` | ja | Größe in Byte laut Absender, für die Anzeige |
| `inhalt` | `bytea` | ja | der Inhalt; `NULL`: liegt nur im Postfach (zu groß, oder nach der Frist entfernt) |
| `typ` | `text` | nein | Content-Type laut Absender — nur Anzeige, nie Grundlage der Einstufung |
| `position` | `integer` | nein | Reihenfolge in der Liste; sonst nach Name |

- **Sichtbar ist ein Anhang nur zu einer Zeile, die in der Modul-View steht** (Rollen, Fenster der View). Alles andere,
  auch eine erfundene oder fremde Anhang-`id`, endet in der neutralen 404.
- **Einstufung durch das Cockpit**, nach Endung und den ersten 16 Byte: *gesperrt* (ausführbar: `.exe .msi .bat .cmd
  .com .scr .ps1 .vbs .js .jse .wsf .jar .lnk .iso .img .dll .hta .reg .msc` oder Inhalt MZ/PE, ELF, Mach-O — nie
  auslieferbar), *Warnung* (Archive, Office mit Makros und das alte Office-Format, HTML, SVG, Widerspruch zwischen Endung
  und Inhalt — Download nach Pflicht-Haken), *liegt im Postfach* (kein Inhalt oder über 10 MB), sonst *normal*.
- **Download:** höchstens 10 MB (das Cockpit misst selbst), 10 s Zeitgrenze, höchstens zwei gleichzeitig, immer als
  `attachment` mit strengen Headern. Die Bestätigung bindet den SHA-256, den die Warnseite gezeigt hat: ändert sich der
  Inhalt dazwischen, wird nichts geliefert.
- **Nachweis:** `cockpit.anhang_download` (Migration 0044) und Protokoll `anhang_heruntergeladen`. **Wer:** jede Rolle,
  die das Modul sieht.
- Für Kundenrollen gilt dieselbe Regel wie für die Modul-View: direkt auf Tabellen, kein `text_intern`. Die Rolle
  `cockpit` braucht `SELECT` auf die Tabellen, aus denen die View liest.
- Fristen (Inhalt nach Ablauf entfernen) gehören zum Fachmodul, nicht ins Cockpit (Kommunikation: COPI-102).

### Bildvorschau: `bildvorschau: true` (optional, COPI-124)

Für Module, deren Anhänge Bilder sind, die man ansehen muss (Beispiel: Bilder für Beiträge), zeigt die
Detailseite Bild-Anhänge direkt unter der Entscheidungskarte. Vorschau gibt es nur, wenn **Endung und Inhalt** PNG, JPEG
oder WebP sind und der Anhang sonst ganz normal ist (keine Warnung, kein Widerspruch, höchstens 10 MB) — nie für GIF
oder SVG. Ausgeliefert wird über `GET /module/<kennung>/<id>/anhang/<anhang>/bild` mit denselben Prüfungen wie der
Download, als `inline` mit dem erkannten Typ (nie dem aus der View), `nosniff`, `no-store` und Sandbox-CSP. Eine
Vorschau ist kein Download und wird nicht als Download nachgewiesen; das Original lädt man weiter über die Liste mit
Warnseite.

## Entscheiden: `eingriffe: [entscheiden]` und `entscheidung:` (COPI-91)

Ein Mensch entscheidet über einen Vorgang, der Agent des Moduls handelt danach (Beispiel „Akquise": Interessant →
Bewerbungsentwurf, Beworben → Lead). Die Karte steht oben auf der Detailseite:

```yaml
  eingriffe: [entscheiden]
  entscheidung:
    titel: "Freigabe des Angebots"
    hinweis: "Wird protokolliert."                                 # optional
    optionen:
      - { wert: annehmen, label: "Angebot annehmen", kurz: "Angenommen", primaer: true }
      - { wert: ablehnen, label: "Ablehnen", kurz: "Abgelehnt", wenn: [offen, annehmen] }
      - { wert: unterschrieben, label: "Vertrag unterschrieben", kurz: "Unterschrieben", wenn: [annehmen] }
    entwurf: { spalte: angebot_text, fassung: angebot_fassung, titel: "Angebot" }   # optional
```

| Feld | Regel | Bedeutung |
| --- | --- | --- |
| `optionen` | 1–10 Optionen (bis Cockpit v0.25.0: 1–6) | Die Knöpfe; welche gerade gehen, bestimmen `wenn` und `entwurf`. Zehn ab COPI-146 („Social": vier zur Themenwahl, vier zum Post) |
| `optionen[].wert` | `^[a-z][a-z_]{0,29}$`, nicht `offen`, je Wert einmal | Was gespeichert und dem Agenten gemeldet wird |
| `optionen[].label` / `kurz` | 1–60 / 1–30 Zeichen | Beschriftung des Knopfs / Wort für Marke und Band |
| `optionen[].wenn` | optional, Standard `[offen]` | In welchem Stand die Option angeboten wird: `offen` (keine Entscheidung) oder Werte anderer Optionen |
| `optionen[].entwurf` | optional, `mit` oder `ohne`; nur mit `entwurf:` | Nur anbieten, wenn die Zeile gerade einen Entwurf hat (`mit`) bzw. keinen (`ohne`) — etwa „Thema wählen" vor dem Artikel, „Freigeben" erst danach. Der Server prüft es beim Absenden erneut. Ab Cockpit v0.21.0 (COPI-125). |
| `entwurf.spalte` / `fassung` | `text` / `integer` in der View | Ein Text des Agenten zur Zeile, in der Karte mit „Text kopieren" (nicht in `spalten`) |
| `entwurf.format` | optional, nur `einfach` | Den Entwurf mit einfacher Formatierung zeigen: Absätze (Leerzeile), Überschriften (`## `, `### `), Listen (Zeilen mit `* ` oder `- `). Sonst nichts — keine Links, kein HTML, alles maskiert. „Text kopieren" nimmt den Originaltext. Ab Cockpit v0.21.0. |
| `optionen[].begruendung` | optional, `pflicht` oder `moeglich` | Die Karte zeigt ein Textfeld für die Begründung. `pflicht`: ohne Text (leer oder nur Leerzeichen) wird nichts gespeichert; `moeglich`: darf leer bleiben. Höchstens 2000 Zeichen. Ohne Angabe gibt es für die Option kein Feld, ein mitgeschickter Text wird verworfen. Ab Cockpit 2.1 (COPI-260). |
| `aufgabe` | optional, `true`/`false` (Standard) | Jede offene Zeile (Status `rot` oder `gelb`) ist eine Aufgabe: sie steht unter „Freigaben" im Posteingang (mit Push) und in „Zu tun", bis sie nicht mehr offen ist; bei einem als Paket installierten Modul auch, bis sie entschieden ist (siehe unten). Anriss ist `uebersicht.kurztext`. Ab Cockpit v0.20.0 (COPI-124). |
| `recht` | optional, nur mit Modul-Manifest; ein Modulrecht ohne Präfix, das in `rechte[]` des Manifests steht | Entscheiden (und Zurücknehmen) darf nur, wer dieses Modulrecht hat; Aufgaben (`aufgabe: true`) erreichen nur Konten mit dem Recht, auch die Spalte „Freigaben“ in „Zu tun“ und den Push. Ein Block ohne Manifest mit `recht` wird beim Einspielen abgelehnt. Ab Cockpit 2.1 (COPI-260). |

- Gespeichert wird im Cockpit (`cockpit.entscheidung`, Migration 0045), nie in der Fachtabelle; jede Entscheidung und
  jeder Rückzug steht im Protokoll (`entscheidung_getroffen`, `entscheidung_zurueckgenommen`). Es gilt die jüngste nicht
  zurückgenommene; „Zurücknehmen" macht die davor wieder geltend.
- **Begründung (COPI-260):** Gespeichert in `cockpit.entscheidung_begruendung` (Migration 0073, 1:1 zur Entscheidung,
  unveränderlich, nie löschen), in derselben Transaktion wie die Entscheidung. Der Text steht **nicht** im Protokoll
  (`einzelheiten` kennt nur Kennungen). Die Karte hat ein gemeinsames Feld für alle Optionen mit `begruendung`; der Server
  prüft Pflicht, Länge und Zeichen gegen die tatsächlich gewählte Option aus dem Block, nicht gegen das Formular. Fehlt der
  Text, ist er zu lang oder enthält er Steuerzeichen außer Zeilenumbruch und Tabulator, Bidi-Steuerzeichen (U+202A–U+202E,
  U+2066–U+2069) oder unsichtbare Zeichen (U+200B–U+200D, U+FEFF), antwortet er mit `422` und derselben Seite samt Hinweis
  und erhaltener Eingabe; gespeichert wird nichts.
  Hat sich der Stand inzwischen geändert, wird auch die Begründung nicht gespeichert.
- **Verlauf (COPI-260):** Unter der Karte listet die Detailseite die Entscheidungen der Zeile, neueste zuerst, auch
  zurückgenommene (mit „Zurückgenommen von …, wann"), je mit `kurz` der Option (gibt es sie im Block nicht mehr, mit dem
  gespeicherten Wert), Person, Zeit und Begründung. Alles maskiert. Gezeigt werden höchstens die jüngsten 100; ältere bleiben
  gespeichert. Verlauf und Begründungen sieht jeder, der die Detailseite sieht, auch ohne `recht` und auch der Betreuer mit
  Freigabe „Lesen".
- **Aufgaben installierter Module (COPI-261):** Die View eines Pakets sieht `cockpit.entscheidung` nicht. Deshalb lässt das Cockpit
  selbst eine Zeile unter „Freigaben", in der Zahl und im Push weg, sobald ihre geltende Entscheidung mindestens so jung ist wie
  `aktualisiert_am`. Ändert der Agent die Zeile danach und bleibt sie rot oder gelb, ist sie wieder eine Aufgabe; nach dem
  Zurücknehmen ebenso. Bei von Hand eingespielten Modulen entscheidet weiter nur der Status in der View.
- Das Formular bindet Konto, Vorgang, Wert und den gezeigten Stand; der Server prüft `wenn` erneut. Hat inzwischen jemand
  anders entschieden, wird nichts gespeichert und die Seite sagt es.
- In der Liste trägt eine Zeile mit geltender Entscheidung die Marke „<kurz> · <Vorname>".
- **Wer:** ohne `recht` jede Rolle, die das Modul sieht (ein Betreuer nur mit Freigabe „Lesen und entscheiden"). Mit `recht`
  zusätzlich nur, wer das Modulrecht hat: ohne eigene Rolle der Betriebs-Admin und der Betreuer, soweit er im Modul handeln
  darf; ein Mitarbeiter nur über eine eigene Rolle, die das Recht bündelt (Handbuch Admin, „Rollen"). Ohne das Recht zeigt
  die Karte den Stand ohne Knöpfe; ein von Hand abgeschicktes Formular bekommt `403`, gespeichert wird nichts.
  **Was der Agent tun muss:** `agenten-api.md`, „Entscheidungen".

## Erfassen: `eingriffe: [erfassen]` und `erfassen:` (COPI-260)

Ein Mensch legt im Cockpit einen neuen Eintrag an (Beispiel „Wissen": eine Idee), der Agent des Moduls holt ihn ab,
schreibt ihn in sein eigenes Schema und quittiert. Die Modulseite zeigt über der Liste den Knopf zum Formular
(`/module/<kennung>/erfassen`) und darunter den Kasten „Erfasst, wird übernommen" mit den eigenen Erfassungen, die der
Agent noch nicht übernommen hat. Ab Cockpit 2.1.

```yaml
  eingriffe: [erfassen]
  erfassen:
    titel: "Neue Idee"
    knopf: "Idee erfassen"
    recht: ideen_erfassen                                       # optional, nur mit Manifest
    felder:
      - { name: titel, label: "Titel", typ: text }
      - { name: beschreibung, label: "Beschreibung", typ: langtext, pflicht: false }
      - { name: bereich, label: "Bereich", typ: auswahl, werte: [technik, vertrieb, betrieb] }
```

| Feld | Regel | Bedeutung |
| --- | --- | --- |
| `titel` / `knopf` | je 1–40 Zeichen | Überschrift des Formulars / Beschriftung des Knopfs auf der Modulseite und im Formular |
| `felder` | 1–10 Felder, je Name einmal | Die Felder des Formulars, in dieser Reihenfolge |
| `felder[].name` | `^[a-z_][a-z0-9_]{0,62}$` (wie ein Spaltenname) | Der Schlüssel in `werte`, den der Agent bekommt |
| `felder[].label` | 1–80 Zeichen | Beschriftung des Felds |
| `felder[].typ` | `text`, `langtext` oder `auswahl` | `text`: eine Zeile, 1–200 Zeichen. `langtext`: mehrzeilig, 1–10.000 Zeichen. `auswahl`: genau einer der `werte` |
| `felder[].pflicht` | optional, Standard `true` | Ein freiwilliges Feld darf leer bleiben; es fehlt dann in `werte` |
| `felder[].werte` | Pflicht bei `auswahl`, sonst verboten; 1–30 Werte, je 1–80 Zeichen, je Wert einmal | Die erlaubten Werte, so gezeigt und so gespeichert |
| `recht` | optional, nur mit Modul-Manifest; ein Modulrecht ohne Präfix aus `rechte[]` | Erfassen darf nur, wer dieses Modulrecht hat (dieselben Regeln wie `entscheidung.recht`); ohne das Recht kein Knopf, Formular und Absenden `403`. Ein Block ohne Manifest mit `recht` wird abgelehnt |

- Nur bei `ansicht: liste-detail`; der Abschnitt ohne den Eingriff (und umgekehrt) wird abgelehnt.
- **Gespeichert wird im Cockpit** (`cockpit.erfassung`, Migration 0074), nie in der Fachtabelle: `werte` als JSON-Objekt aus
  Zeichenketten, nur die deklarierten Felder. Kein Bearbeiten, kein Löschen. Im Protokoll stehen nur die Nummern
  (`erfassung_angelegt`, `erfassung_uebernommen`, `erfassung_verworfen`), nie ein Feldwert.
- **Der Server prüft beim Absenden jede Regel erneut:** ein Feld, das der Block nicht kennt, ein leeres Pflichtfeld, eine zu
  lange Eingabe, ein Wert außerhalb der Auswahl oder ein unzulässiges Zeichen (Steuerzeichen außer Zeilenumbruch und Tabulator im
  `langtext` — im einzeiligen `text` auch diese beiden —, Bidi-Steuerzeichen, unsichtbare Zeichen; dieselbe Regel wie bei der Begründung) lassen die ganze Erfassung scheitern — `422`,
  dieselbe Seite mit Hinweis und erhaltener Eingabe, gespeichert wird nichts. Das Formular trägt eine signierte
  Bestätigung (an Konto und Modul gebunden) und braucht eine belegte Herkunft (sonst `403`); es geht ohne Skript.
- **Übernahme:** Der Agent liest die offenen Erfassungen (`GET /intern/vorgaenge/erfassungen`, Recht `vorgang_lesen`),
  schreibt den Eintrag in sein Schema und quittiert mit der `id`, unter der die Zeile in der View erscheint
  (`POST /intern/vorgaenge/erfassungen/:id/uebernommen`, Recht `modul_schreiben`). Danach verschwindet die Erfassung aus
  dem Kasten. **Was der Agent tun muss:** `agenten-api.md`, „Erfassungen".
- **Verwerfen:** Ein Betriebs-Admin (auch der vertretende Betreuer und auf der Betreiber-Instanz der Betreuer) sieht im
  Kasten zusätzlich die offenen Erfassungen der anderen und kann jede offene Erfassung verwerfen — sie wird markiert, nicht
  gelöscht, und der Agent bekommt sie nicht mehr. Andere Rollen bekommen beim Verwerfen `403`. Eine verworfene Erfassung
  lässt sich nicht mehr übernehmen und eine übernommene nicht mehr verwerfen (die Datenbank lehnt beides ab, Trigger in
  Migration 0074). War die Seite zu lange geöffnet, verwirft der Knopf nichts; die Modulseite sagt es.
- **Deaktiviertes Modul:** Offene Erfassungen bleiben liegen, bis das Modul wieder aktiv ist — der Agent bekommt sie solange
  nicht (seine Abfrage bekommt `404` wie für ein unbekanntes Modul), der Kasten ist nicht zu sehen, nichts wird verworfen. Nach dem Aktivieren holt der Agent sie wie gewohnt ab.
- Die Zeilen-`id` `erfassen` ist reserviert (siehe „Pflichtspalten").

## Beauftragen: `eingriffe: [beauftragen]` und `auftraege:` (COPI-260)

Ein Mensch beauftragt an einer Zeile die Fähigkeit eines **anderen** Moduls (Beispiel: an einer geplanten Idee des Moduls
„Wissen" den Knopf „Ticket erzeugen", das Modul „Tickets" legt es an). Der Agent des Zielmoduls holt den Auftrag ab, nimmt ihn
an und meldet einen Schlüssel und einen Link; beide stehen dann auf der Detailseite der Zeile. Ab Cockpit 2.6.

```yaml
  eingriffe: [beauftragen]
  auftraege:
    - kennung: ticket
      an: tickets.anlegen                                       # <modulkennung>.<faehigkeit>
      label: "Ticket erzeugen"
      hinweis: "Der Agent legt das Ticket an und trägt den Link hier ein."   # optional
      recht: tickets_beauftragen                                # optional, nur mit Manifest
      wenn: { spalte: stand, werte: [geplant] }
      titel: titel
      beschreibung: text                                        # optional
      domains: [tickets.example.com]
```

| Feld | Regel | Bedeutung |
| --- | --- | --- |
| `auftraege` | 1–3 Einträge | Je Eintrag eine Karte auf der Detailseite |
| `kennung` | `^[a-z0-9][a-z0-9-]{0,62}$`, je Block einmal | Kennung des Auftrags; je Zeile und Kennung gibt es höchstens einen lebenden Auftrag. Nicht mehr ändern: unter einer neuen Kennung erscheinen bestehende Aufträge nicht |
| `an` | `<modulkennung>.<faehigkeit>` | Das Zielmodul und eine Fähigkeit aus dessen Manifest (`bietet[]`, `modul-manifest.md`) |
| `label` / `hinweis` | 1–60 / 1–300 Zeichen | Beschriftung von Karte und Knopf / optionaler Satz darunter |
| `wenn` | `{ spalte, werte }`, 1–20 Werte, je 1–80 Zeichen | Der Knopf erscheint nur, wenn die Spalte genau einen dieser Werte trägt |
| `titel` | Name einer Textspalte | Titel des Auftrags, einzeilig, auf 200 Zeichen gekürzt; ohne Titel gibt es keinen Knopf |
| `beschreibung` | optional; Name einer Spalte im Format `text` oder `langtext` | Beschreibung, auf 10.000 Zeichen gekürzt |
| `domains` | 1–20 Hosts, oder stattdessen `domains_aus` | Wohin der gemeldete Link führen darf, dieselbe Regel wie bei „Link" (`https`, Host genau oder als Subdomain) |
| `domains_aus` | statt `domains`; nur mit Modul-Manifest | Kennung einer Text-Einstellung mit den Hosts (ab Cockpit 2.10, `modul-manifest.md`). Ohne gültigen Wert kein Knopf |
| `recht` | optional, nur mit Modul-Manifest; ein Modulrecht ohne Präfix aus `rechte[]` | Beauftragen und zurückziehen darf nur, wer dieses Modulrecht hat (dieselben Regeln wie `entscheidung.recht`); ohne das Recht kein Knopf, Absenden `403`. Den Stand sieht jeder, der die Zeile sieht |

`wenn.spalte`, `titel` und `beschreibung` nennen Spalten aus `spalten` oder die Pflichtspalten `titel` und `status`. In der View
haben sie den Typ `text` oder `character varying`, sonst lehnt das Einspielen den Block ab. `status` trägt immer `rot`, `gelb`
oder `gruen`: bei `wenn.spalte: status` sind nur diese Werte erlaubt; eigene Stände wie `geplant` gehören in eine eigene
Textspalte.

- Nur bei `ansicht: liste-detail`; der Abschnitt ohne den Eingriff (und umgekehrt) wird abgelehnt.
- **Das Zielmodul darf fehlen.** Beim Einspielen ist das kein Fehler. Solange es fehlt, inaktiv ist oder die Fähigkeit nicht
  anbietet, erscheint der Knopf nicht. Ein schon erteilter Auftrag samt Ergebnis bleibt sichtbar.
- **Gespeichert wird im Cockpit** (`cockpit.auftrag`, Migration 0081), nie in einer Fachtabelle. Titel und Beschreibung liest der
  Server beim Absenden frisch aus der View; danach steht der Inhalt fest, auch wenn sich die Zeile ändert, ebenso `domains`. Im
  Protokoll steht nur die Nummer (`auftrag_angelegt`, `auftrag_zurueckgezogen`, `auftrag_angenommen`, `auftrag_erledigt`).
- **Der Server prüft beim Absenden alles erneut:** Zugriff, Herkunft und Recht (sonst `403`), die signierte Bestätigung (an Konto,
  Modul, Zeile und Auftrag gebunden), die Zeile und `wenn`, dann das Zielmodul. Passt etwas nicht mehr, wird nichts beauftragt und
  die Detailseite sagt es.
- **Der Weg:** offen → angenommen → erledigt, oder offen → zurückgezogen. Zurückziehen geht, bis der Agent angenommen hat, auch wenn
  die Zeile nicht mehr zu `wenn` passt; danach ist ein neuer Auftrag möglich. Ein **erledigter** Auftrag verhindert einen zweiten an
  derselben Zeile. Gelöscht wird nie; die Datenbank lehnt jeden anderen Übergang ab (Trigger in Migration 0081).
- **Gleichzeitig:** Klicken zwei Personen zugleich, entsteht genau ein Auftrag, und die zweite sieht den Hinweis. Zieht jemand zurück,
  während der Agent annimmt, gelingt genau eines von beiden.
- **Deaktiviertes Quellmodul:** Neue Aufträge gibt es nicht, bestehende bleiben für das Zielmodul abholbar.
- **Verschwundene Zeile:** Fällt die Zeile aus der View, gibt es keine Detailseite mehr und damit kein Zurückziehen; der offene
  Auftrag bleibt für den Agenten abholbar.
- **Ergebnis in der View zeigen (nur von Hand eingespielte Module):** Ein mit `modul-einspielen` eingespieltes Modul darf in
  seiner View `cockpit.auftrag` und `cockpit.entscheidung` lesen (nur lesen). **Ein als Paket installiertes Modul kann das nicht**:
  Seine Rolle darf im Schema `cockpit` nichts; der Agent holt die Ergebnisse in das eigene Schema
  ([Modul-Manifest](modul-manifest.md#entscheidungen-und-aufträge-im-eigenen-schema)). Für `cockpit.auftrag` sind die Bedingungen
  `von_modul` (die eigene Kennung), `vorgang_id` (die `id` der Zeile), `kennung` (die des Auftrags), `erledigt_am IS NOT NULL`
  und `geloescht_am IS NULL`; so trifft höchstens eine Zeile. Die Ergebnisspalten sind `ergebnis_schluessel` und `ergebnis_url`:

  ```sql
  LEFT JOIN cockpit.auftrag a
    ON a.von_modul = 'wissen' AND a.vorgang_id = i.id AND a.kennung = 'ticket'
   AND a.erledigt_am IS NOT NULL AND a.geloescht_am IS NULL
  ```
- **Was die Agenten tun müssen:** `agenten-api.md`, „Aufträge".

## Karten auf der Übersicht: `uebersicht:` (optional)

Seit COPI-81 (Entscheidung Stefan, 28.09.2026) meldet ein Modul seine Karten für das Dashboard der Übersicht (`/`)
selbst an — mit einem zusätzlichen Abschnitt im Block. Ohne ihn erscheint das Modul nur unter „Module".

```yaml
  uebersicht:
    titel: "Server & Dienste"                   # optional
    kurztext: text                              # Pflicht
    verlauf: v_modul_server_zustand_verlauf     # optional
    reihenfolge: 10                             # optional
    art: karten                                 # optional: karten (Standard) oder liste
```

| Feld | Regel | Bedeutung |
| --- | --- | --- |
| `titel` | optional, 1–40 Zeichen | Überschrift des Abschnitts auf der Übersicht; ohne Angabe der `menuename`. |
| `kurztext` | Pflicht; Name einer in `spalten` **deklarierten** Spalte | Der Text der Karte (und der Satz im Zustandsband). Eine nicht deklarierte Spalte wird abgelehnt. |
| `verlauf` | optional; wie `view`: `^v_modul_[a-z0-9_]{1,55}$` | Die Verlaufs-View für die 24-Stunden-Bänder und das Wochendiagramm. Ohne sie bleiben die Bänder neutral. |
| `reihenfolge` | optional, ganze Zahl 0–1000, Standard 100 | Reihenfolge der Abschnitte (kleiner zuerst), bei Gleichstand nach `menuename`. |
| `art` | optional; `karten` (Standard) oder `liste`; `liste` ohne `verlauf` | Wie das Modul erscheint (COPI-122, ab Cockpit v0.19.0): als aufklappbarer Bereich mit Karten, der in Statuszeile, Kennzahlen und Woche zählt, oder als kompakte Liste in der Team-Reihe (siehe unten). |

Auch hier gilt: **unbekannte Felder werden abgelehnt**, und `uebersicht:` ist nur beim Ansichtstyp `liste-detail`
erlaubt. Sichtbar ist der Abschnitt nach derselben Regel wie die Modulseite (`rollen`, der Betreuer nach `art` und Freigabe).

**Karten.** Eine Karte ist eine Zeile der Modul-View: `titel`, `status`, `aktualisiert_am` und die `kurztext`-Spalte;
die ganze Karte verlinkt auf `/module/<kennung>/<id>`. Sortiert rot → gelb → grün, dann nach `titel`; je Modul
höchstens **24 Karten** (die schlimmsten), dazu „+ n weitere" mit Link aufs Modul. Ein unbekannter `status` zeigt
sich neutral mit seinem eigenen Wort und zählt für Zustandsband und Kennzahlen als gelb („im Zweifel gelb").

**Bereich (COPI-122).** Je Modul mit Karten ein aufklappbarer Bereich: der Kopf fasst zusammen („1 Störung · 3 Achtung
· 4 laufen" bzw. „Alle 8 laufen · zuletzt geprüft vor 4 Min."); offen, sobald etwas nicht grün ist. Volle Karten gibt
es nur für Gelb und Rot, grüne Zeilen stehen als kleine Chips darunter. Ist alles grün, merkt sich der Browser auf/zu.

**Team-Liste (`art: liste`, COPI-122).** Für die Arbeit eines Agenten statt eines Dienstes (etwa Maras Posts der
Woche): eine kompakte Karte in der Team-Reihe (je ½ Breite) mit höchstens vier Zeilen — offene (nicht grüne) zuerst,
dann die jüngsten nach `aktualisiert_am` —, je Zeile Titel, Status als Wort, `kurztext` und Zeit, im Kopf die Zahl der
offenen Zeilen (Rot und Gelb; ein eigenes Wort ohne Farbe wie „Nicht gewählt" zählt nicht, ab v0.21.0). Eine Liste zählt
**nicht** in Statuszeile, Kennzahlen und Woche.

### Die Verlaufs-View

| Spalte | Postgres-Typ (genau dieser) | Bedeutung |
| --- | --- | --- |
| `id` | `text` | Dieselben ids wie in der Modul-View — so findet ein Verlaufspunkt seine Karte. |
| `zeitpunkt` | `timestamp with time zone` | Wann dieser Zustand galt (bzw. gemeldet wurde). |
| `status` | `text` | `gruen`, `gelb` oder `rot`; ein anderer Wert wird übergangen. |
| `wert` | `numeric`, **optional** (COPI-83) | Der Messwert zu diesem Zeitpunkt — die Punkte der Kurven. `NULL` unterbricht die Kurve. |
| `einheit` | `text`, **optional** (COPI-83) | Wird geprüft, aber nicht gezeigt: die Einheit der Kurve ist die der Zeile in der Modul-View. |

Es gelten **dieselben Regeln wie für die Modul-View**: im Schema `cockpit`, wirklich eine View, Typen genau, für
Kundenrollen kein `text_intern` und nur Tabellen als Quelle, Eigentümer die Rolle `cockpit`. Geprüft wird beim
Einspielen (eine fehlende oder falsche Verlaufs-View lässt `modul-einspielen` scheitern) **und vor jedem Lesen**.
Gelesen wird in einer eigenen lesenden Transaktion mit **2 Sekunden** Timeout, nur die letzten **7 Tage**
(`WHERE zeitpunkt >= …`) und nur die ids der gezeigten Karten, höchstens 20.000 Zeilen — ein Index auf
(`id`, `zeitpunkt`) bzw. der Quellspalten lohnt sich. Scheitert Prüfung oder Lesen, erscheinen die Karten trotzdem,
nur die Bänder bleiben neutral; der Grund steht im Log.

**Wie gerechnet wird.** Das Band einer Karte hat 24 gleitende Stunden bis jetzt. Je Stunde gilt der **schlimmste**
Verlaufspunkt darin; eine Stunde ohne Punkt übernimmt den **zuletzt bekannten** Status davor (auch aus einem Punkt
vor dem Band, innerhalb der 7 Tage); ist nichts bekannt, bleibt sie neutral. Die jüngste Stunde zeigt zusätzlich den
aktuellen `status` der Karte (der schlimmere zählt), damit ein überfälliges Gelb sichtbar ist. Die Verfügbarkeit ist
der Anteil grüner unter den belegten Stunden, abgerundet. Das Wochendiagramm zählt je Kalendertag (Europe/Berlin)
und Stunde den schlimmsten Status über alle Karten.

Ein durchgespieltes Beispiel: [`docs/beispiele/v_modul_server_zustand_verlauf.sql`](beispiele/v_modul_server_zustand_verlauf.sql).
Reihenfolge beim Einspielen: **erst beide Views, dann der Block**.

### Messwert und Kurven (COPI-83)

Trägt eine Zeile einen `wert`, zeigt sie ihn — alles serverseitiges Inline-SVG ohne Skript, mit Textalternative
(„Plattenplatz, letzte 24 Stunden: 80 – 86 %, aktuell 86 %"):

- **Karte im Dashboard:** unter dem Kopf groß der Wert mit Einheit (bei Gelb/Rot in der Zustandsfarbe), rechts „von
  100 %" und darunter der Füllbalken (nur mit `wert_max`), dann die **24-Stunden-Kurve** aus der Verlaufs-View mit der
  Zeile „vor 24 Std. · 80 – 86 % · jetzt", dann der Kurztext. Die Kurve **ersetzt** auf dieser Karte das
  Statusband; eine Karte ohne `wert` bleibt genau wie vorher.
- **Kachel der Modulseite** (`darstellung: kacheln`): der Wert rechts im Kopf („aktuell"), über dem Band eine
  **7-Tage-Kurve** mit Tageskürzeln und „min. 71 % · max. 86 %", bei `wert_warnung` die gestrichelte Warnlinie; das
  7-Tage-Band bleibt darunter, schmaler.
- **Skalierung:** mit `wert_max` von 0 (bzw. dem kleinsten Wert, falls negativ) bis `wert_max`, sonst kleinster bis
  größter Wert mit 10 % Luft; die Warnschwelle liegt immer im Bereich. Punkte ohne `wert` unterbrechen die Linie,
  ohne jeden Wert im Zeitfenster gibt es keine Kurve (der Wert selbst erscheint trotzdem). Zahlen deutsch: `86`,
  `0,5`, `1.234`.

## Ansichtstyp Kennzahlen: `ansicht: kennzahlen` (COPI-98)

Für Module, die **Summen über einen Zeitraum** zeigen statt Zeilen mit Zustand — Kosten, Mengen, Anzahlen. Die Seite
`/module/<kennung>` zeigt dann: den Zeitraum als Chips (Heute, 7 Tage, 30 Tage, Monat, Vormonat — Links, ohne Skript),
die Kennzahlen, ein Balkendiagramm des Hauptwerts je Tag, die Aufteilungen und die Anteile. Eine Detailseite gibt es
nicht, Eingriffe auch nicht.

```yaml
cockpit:
  kennung: ki-verbrauch
  menuename: "KI-Verbrauch"
  ansicht: kennzahlen
  view: v_modul_ki_verbrauch
  spalten:
    - { name: wert, label: "Kosten", format: euro }
    - { name: tokens, label: "Tokens", format: zahl, davon: { name: tokens_cache_lesen, text: "aus dem Cache gelesen" } }
    - { name: einsaetze, label: "Einsätze", format: zahl }
  aufteilungen:
    - { name: projekt, label: "Je Projekt", filter: true, darunter: { name: ticket, label: "Je Ticket" } }
    - { name: modell, label: "Je Modell" }
  anteile:
    - { name: wert_geschaetzt, label: "geschätzt", text: "Anteil der Kosten aus geschätzten Tokens" }
    - { name: ohne_preis, label: "ohne Preis", format: anzahl }
  hinweise: v_modul_ki_verbrauch_hinweise
  rollen: [betreuer]
  eingriffe: []
  uebersicht: { titel: "KI-Verbrauch", reihenfolge: 20 }
```

| Feld | Regel | Bedeutung |
| --- | --- | --- |
| `spalten` | 1–8, davon höchstens 6 sichtbar; die **erste heißt `wert`**; `format` `zahl` (Standard) oder `euro` | Die Kennzahlen: je Spalte die Summe über den Zeitraum. `wert` ist der Hauptwert — ihn zeigen Diagramm, Aufteilungen, Anteile und die Karte der Übersicht. Dazu kommt von selbst „Je Tag" (Tagesschnitt und höchster Tag des Hauptwerts). |
| `spalten[].verborgen` | optional; nur `true` (COPI-265) | Die Spalte wird gelesen, summiert und wie jede andere auf `numeric` geprüft, erscheint aber **nicht als Kachel** — sie dient nur als Rechengröße (etwa als Nenner einer Quote). Nicht an `wert`, nicht zusammen mit `davon`. |
| `quoten` | optional, höchstens 6; je `name`, `label` (1–80 Zeichen), `zaehler`, `nenner`, `format` | Quoten (COPI-265), siehe „Quoten" unten. |
| `trichter` | optional; 2–6 Spaltennamen in Stufenfolge (COPI-271) | Der Abschnitt „Trichter", siehe „Trichter" unten. |
| `spalten[].davon` | optional; `name` (Spalte) und `text` (1–60 Zeichen) | Ein Teil dieser Kennzahl, gezeigt als „davon 95 % aus dem Cache gelesen". |
| `aufteilungen` | optional, höchstens 4; je `name` (Textspalte), `label` | Der Hauptwert je Wert der Spalte, größte zuerst, fünf Zeilen und „+ n weitere". Zeilen ohne Wert (`NULL`) heißen „nicht zugeordnet". |
| `aufteilungen[].filter` | optional, bei **höchstens einer** Aufteilung | Jede Zeile verlinkt auf die Seite, gefiltert auf ihren Wert (`?filter=<wert>`, `-` für „ohne Wert"). Der Filter gilt für alle Flächen der Seite. |
| `aufteilungen[].darunter` | optional, nur mit `filter: true`; `name`, `label` | Die Spalte, die gefiltert an die Stelle der Aufteilung tritt („Je Ticket" statt „Je Projekt"). |
| `aufteilungen[].tabelle` | optional, nur mit `filter: true` (COPI-272) | Statt der Balkenliste eine Vergleichstabelle, siehe „Vergleichstabelle" unten. Ohne `filter: true` wird der Block beim Einspielen abgelehnt (`aufteilungen[n].tabelle`). |
| `anteile` | optional, höchstens 4; je `name` (numerische Spalte), `label`, optional `text` (bis 120 Zeichen) und `format` | Teilbeträge des Hauptwerts im Block „Wie belastbar sind die Zahlen?". `format: anteil` (Standard) zeigt Prozent des Hauptwerts, `format: anzahl` die Summe als Zahl — ab 1 als Warnung („Achtung:"). |
| `hinweise` | optional; Viewname wie `view` | Eine View mit Warnzeilen (siehe unten). |
| `uebersicht` | optional; nur `titel` und `reihenfolge` | Eine Karte auf der Übersicht: der Hauptwert des laufenden Monats, der Vormonat, die letzten 30 Tage. `kurztext` und `verlauf` gibt es hier nicht. Hat die Hinweis-View Zeilen, ist die Karte gelb und nennt die erste. |
| `eingriffe` | immer `[]` | Es gibt keine Zeile, an der man eingreifen könnte. |

`darstellung` gibt es bei Kennzahlen nicht. Jede Spalte der View darf im Block nur einmal vorkommen. Die Grenze von
4 Einträgen gilt weiter für `aufteilungen` und `anteile`.

### Vergleichstabelle je Aufteilung (COPI-272)

```yaml
aufteilungen:
  - { name: bereich, label: "Je Standort", filter: true, tabelle: true }
```

Eine Aufteilung mit `filter: true` kann `tabelle: true` tragen. Sie zeigt dann statt der Balkenliste eine Tabelle:

- **Zeilen:** eine je Wert der Spalte, mit allen sichtbaren Spalten und allen Quoten; sortiert nach dem Hauptwert
  `wert`, größte zuerst, bei Gleichstand nach Name. Höchstens 20 Zeilen, darunter „+ n weitere". Zeilen ohne Wert heißen
  „nicht zugeordnet". Jeder Name verlinkt auf die gefilterte Seite. Einen Vergleich mit der Vorperiode gibt es hier nicht.
- **„Alle"** steht als letzte Zeile und kommt aus den Gesamtsummen des Zeitraums, nicht aus den gezeigten Zeilen.
- **Quoten** je Zeile: Summe des Zählers geteilt durch Summe des Nenners dieser Zeile; Nenner 0 oder leer ergibt „–".
- **Gelesen** wird mit einer zusätzlichen Abfrage (`GROUP BY` über alle Spalten aus `spalten`, auch die verborgenen).
- **Gefiltert** entfällt die Tabelle: es gilt `darunter` als Balkenliste, ohne `darunter` entfällt die Fläche.

### Quoten und verborgene Spalten (COPI-265)

Eine Quote teilt zwei Kennzahlen, etwa Kosten pro Lead. Das Beispiel
[`docs/beispiele/kundengewinnung.cockpit.yaml`](beispiele/kundengewinnung.cockpit.yaml) (View:
[`v_modul_kundengewinnung.sql`](beispiele/v_modul_kundengewinnung.sql)):

```yaml
  spalten:
    - { name: wert, label: "Werbeausgaben", format: euro }
    - { name: leads, label: "Leads" }
    - { name: leads_kennung, label: "Leads mit Kennung", verborgen: true }
  quoten:
    - { name: kosten_lead, label: "Kosten pro Lead", zaehler: wert, nenner: leads_kennung, format: euro }
```

| Feld | Regel | Bedeutung |
| --- | --- | --- |
| `quoten[].name` | Bezeichner wie bei Spalten; eindeutig, gleicht keiner Spalte | Nur Kennung der Quote; sie ist **keine** Spalte der View. |
| `quoten[].label` | 1–80 Zeichen | Beschriftung der Kachel. |
| `quoten[].zaehler`, `nenner` | je eine Spalte aus `spalten`, auch eine verborgene; verschieden | Was durch was geteilt wird. Verstöße lehnt das Einspielen mit Feld und Grund ab. |
| `quoten[].format` | Pflicht: `euro`, `zahl` oder `prozent` | `euro` wie die übrigen Beträge („42,10 €"); `zahl` mit höchstens einer Nachkommastelle („5,8"); `prozent` ist der Quotient mal 100, höchstens eine Nachkommastelle, mit „ %" („12,5 %"). |

- **Gerechnet wird** die Summe des Zählers geteilt durch die Summe des Nenners über den ganzen Zeitraum, mit dem aktiven
  Filter — nie die Summe oder das Mittel von Tagesquoten (100 € bei 1 Lead und 100 € bei 9 Leads ergeben 20 € pro
  Lead, nicht 55,56 €). Ein Nenner von 0 oder ohne Wert ergibt „–"; ein leerer Zähler zählt als 0.
- **Kacheln:** Jede Quote ist eine eigene Kachel nach den Spalten-Kacheln und „Je Tag", in deklarierter Reihenfolge. Der
  Zusatz nennt die Quote der Vorperiode mit demselben Text wie beim Hauptwert („Vormonat bis zum selben Tag: 42,10 €"),
  aus den Summen der Vorperiode und mit demselben Filter — auch auf der gefilterten Seite. Ergibt die Vorperiode „–",
  entfällt der Zusatz.
- **Nur Verweise:** Quoten verweisen auf Spalten und bringen keine neuen Spaltennamen; die Regel „jede Spalte der View
  nur einmal" bleibt, die View braucht für Quoten nichts Neues.
- **Verborgene Spalten** (`verborgen: true`) zählen zu den höchstens 8 Spalten, aber nicht zu den höchstens 6
  sichtbaren. Bei anderen Ansichtstypen gibt es weder `quoten` noch `verborgen`.

### Trichter (COPI-271)

`trichter` zeigt Stufen eines Ablaufs nebeneinander mit der Übergangsquote zwischen je zwei Stufen. Das Beispiel
[`docs/beispiele/kundengewinnung.cockpit.yaml`](beispiele/kundengewinnung.cockpit.yaml) hat:

```yaml
  trichter: [leads, termine, angebote, auftraege]
```

- **Regeln:** 2 bis 6 Namen. Jeder steht in `spalten`, ist dort sichtbar (nicht `verborgen`), hat das Format `zahl`
  (Standard) und kommt im Trichter nur einmal vor. Sonst lehnt das Einspielen mit Feld und Grund ab. `trichter` gibt es
  nur bei `ansicht: kennzahlen`.
- **Nur Verweise:** `trichter` deklariert keine Spalten; die Regel „jede Spalte der View nur einmal" bleibt unverändert.
- **Werte:** je Stufe die Summe der Spalte im Zeitraum, mit dem aktiven Filter. Die Übergangsquote ist Stufe n+1 geteilt
  durch Stufe n, gerechnet und formatiert wie eine Quote mit `format: prozent` (`kennzahlen-quoten.ts`), als Text mit
  Bezug („62,5 % von Leads"). Ist Stufe n gleich 0 oder leer, steht „–". Werte über 100 % werden nicht gekappt. Einen
  Vergleich mit der Vorperiode gibt es im Trichter nicht.
- **Seite:** eigener Abschnitt „Trichter" direkt nach den Kacheln, vor dem Diagramm, als geordnete Liste. Schmale
  Bildschirme zeigen die Stufen untereinander. Ohne `trichter` gibt es den Abschnitt nicht.

### Die Kennzahlen-View

| Spalte | Postgres-Typ (genau dieser) | Bedeutung |
| --- | --- | --- |
| `tag` | `date` | Der Kalendertag der Zeile. Das Cockpit summiert je Tag und je Zeitraum. |
| `wert` | `numeric` | Der Hauptwert. `NULL` zählt nicht mit (etwa Kosten ohne Preis). |
| jede Spalte aus `spalten` (auch verborgene), `davon`, `anteile` | `numeric` | Wird summiert. Ganze Zahlen in der View casten (`einsaetze::numeric`). |
| jede Spalte aus `aufteilungen`, `darunter` | `text` | Wird gruppiert. |

Die View darf beliebig fein sein (eine Zeile je Tag und Kombination der Aufteilungen) — das Cockpit bildet die Summen
selbst. Anders als bei Liste+Detail **rechnet** das Cockpit hier über der View; deshalb wird der Typ **jeder
deklarierten Spalte** geprüft, beim Einspielen und vor jedem Lesen. Sonst gelten dieselben Regeln wie für jede
Modul-View: Schema `cockpit`, wirklich eine View, Eigentümer die Rolle `cockpit`, für Kundenrollen nur Tabellen als
Quelle und kein `text_intern`, 2 Sekunden Timeout. Ein Index auf dem Tag der Quelltabelle lohnt sich.

**Zeiträume** sind Berliner Kalendertage, heute eingeschlossen. Der Vergleich im Zusatz des Hauptwerts ist bei „Heute"
gestern, bei „7 Tage" und „30 Tage" der gleich lange Zeitraum davor, bei „Monat" der Vormonat bis zum selben Tag, bei
„Vormonat" der Monat davor. Gefiltert steht dort stattdessen der Anteil am ungefilterten Zeitraum.

### Die Hinweis-View

| Spalte | Postgres-Typ | Bedeutung |
| --- | --- | --- |
| `titel` | `text` | Überschrift der Warnung („37 Einsätze ohne Preis"). Die Seite setzt „Achtung:" davor. |
| `text` | `text` | Ein Satz dazu. |

Jede Zeile ist eine Warnung über den Zahlen; ohne Anlass ist die View leer. Gezeigt werden höchstens fünf. Scheitert
die Hinweis-View (Prüfung oder Lesen), erscheinen die Zahlen trotzdem, nur ohne Warnzeilen. Texte werden immer
maskiert und nie verlinkt.

Ein durchgespieltes Beispiel: [`docs/beispiele/v_modul_ki_verbrauch.sql`](beispiele/v_modul_ki_verbrauch.sql),
[`docs/beispiele/v_modul_ki_verbrauch_hinweise.sql`](beispiele/v_modul_ki_verbrauch_hinweise.sql) und
[`docs/beispiele/ki-verbrauch.cockpit.yaml`](beispiele/ki-verbrauch.cockpit.yaml). Reihenfolge beim Einspielen wie
immer: **erst die Views, dann der Block**.

## Fachmigrationen: `fach` (optional, COPI-107)

Hat ein Modul eigene **Fachtabellen** (z. B. `kommunikation.vorgang`), ändert sie der Einrichter — nie das Cockpit, und
im Pilot auch kein Agent (Empfehlung Alex zu COPI-106: dafür bräuchte er DDL- und Rollenrechte weit über
`cockpit-update` hinaus). Damit das nachvollziehbar und prüfbar bleibt:

- **Ablage:** je Fachschema ein Ordner, **der Ordnername ist das Schema**: `sql/<schema>/NNNN_<beschreibung>.sql` in
  agent-blueprints (Beispiel im Cockpit-Repo: `docs/demo/fach/eingang/0001_vorgang.sql`).
- **Buchführung:** `<schema>._migration` (`version int PRIMARY KEY`, `herkunft`, `angewendet_am`, `angewendet_von`),
  mit Löschsperre. 0001 legt sie an. Jede Datei ist **eine Transaktion** (`BEGIN … COMMIT`), bricht ab, wenn ihre
  Version schon gebucht ist, und schreibt am Ende ihre Buchungszeile. Die Herkunft
  (`agent-blueprints@<commit>:<schema>/<datei>`) kommt aus der Sitzungseinstellung `fach.herkunft`, sonst „unbekannt".
- **Einspielen:** in Nummernfolge, gebuchte Versionen überspringen, beim ersten Fehler aufhören —
  `agent-blueprints/sql/fach-migrieren.sh` (Server), `scripts/dev/fach-migrationen.ts` (lokal, Tests).
- **Nur hinzufügen:** neue Tabellen, neue Spalten (nullable oder mit Default), neue Indizes (ohne `CONCURRENTLY` — das
  geht nicht in einer Transaktion), neue Funktionen und Trigger. **Verboten:** `DROP TABLE`/`DROP COLUMN`, `TRUNCATE`,
  `DELETE`, ein umbenennendes `RENAME`, `ALTER … TYPE` (Regel „nie löschen"). Ein Trigger darf zum Neuanlegen
  gelöscht werden; Daten nie.
- **Keine Down-Migrationen:** Der Rückweg eines Moduls (Views und Block auf einen älteren Stand) muss auf dem neuen
  Schema laufen — deshalb nur hinzufügen. Neue Spalten einer View nur **am Ende** (sonst scheitert `CREATE OR REPLACE`).
- **Nie eine eingespielte Datei ändern:** eine Änderung ist die nächste Nummer.
- **Reihenfolge beim Einrichten:** Fachmigrationen → Rechte (der Rolle des Cockpits `SELECT` auch auf
  `<schema>._migration`) → View → Block.

Im Block nennt `fach` die Version, die View und Block brauchen:

```yaml
  fach: { schema: kommunikation, mindestens: 1 }
```

| Feld | Regel |
| --- | --- |
| `schema` | `^[a-z][a-z0-9_]{0,62}$`; nicht `cockpit`, `public`, `information_schema` oder `pg_*` |
| `mindestens` | ganze Zahl 1–9999 |

`modul-einspielen` liest vor der Katalogprüfung `max(version)` aus `<schema>._migration` und lehnt ab, wenn die
Buchführung fehlt, das Leserecht fehlt oder die Version nicht reicht — mit der fehlenden Nummer in der Meldung
(„Fachmigration 0002 fehlt: kommunikation ist bis 0001 eingespielt, der Block verlangt 0003."). Geprüft wird nur
beim Einspielen: gebuchte Migrationen verschwinden nie (Löschsperre).

## Einspielen

Reihenfolge: **erst die View, dann der Block** — der Block wird gegen die vorhandene View geprüft.

```bash
# 1. View anlegen und der Rolle cockpit übergeben (als Verwaltung, wie in docs/installation.md Abschnitt 2)
docker compose exec -T <postgres-dienst> psql -U postgres -v ON_ERROR_STOP=1 -d <datenbank> < v_modul_server_zustand.sql
docker compose exec -T <postgres-dienst> psql -U postgres -v ON_ERROR_STOP=1 -d <datenbank> <<'SQL'
ALTER VIEW cockpit.v_modul_server_zustand OWNER TO cockpit;
-- nur für Fachtabellen außerhalb des Schemas cockpit, je Quelltabelle:
-- GRANT SELECT ON <schema>.<tabelle> TO cockpit;
SQL

# 2. Block einspielen: die Block-Datei unter module/ (eine ganze Blueprint-YAML ginge auch, siehe unten)
docker compose exec -T cockpit node dist/cli/index.js modul-einspielen \
  --herkunft "agent-blueprints@<commit>:module/server-zustand.cockpit.yaml" < server-zustand.cockpit.yaml

# 3. Nachsehen, was aktiv ist
docker compose exec cockpit node dist/cli/index.js module-auflisten
```

`-T` ist nötig, damit `docker compose exec` die Standardeingabe durchreicht. Läuft das über `ssh host 'bash -s'`,
`</dev/null` an jedes andere `exec` hängen, sonst liest es das restliche Skript mit. `--herkunft` ist frei, aber empfohlen:
es steht in der Registry und beantwortet später „woher kam diese Version?". In der Form
`agent-blueprints@<commit>:<pfad>` lässt sich das Modul außerdem unter Verwaltung → Updates per Antrag aktualisieren (COPI-106),
und ein laufender Modul-Antrag auf diesen Commit ist mit dem Einspielen erledigt. Der Admin-Agent spielt per Antrag nur
Module ein, deren **aktive** Herkunft unter `module/<kennung>.cockpit.yaml` liegt, denn `einspielen` in agent-blueprints
(COPI-127) kennt nur diesen Pfad. Zieht ein Block dorthin um, läuft der erste Wechsel einmal von Hand auf dem Host
(`einspielen <kennung> <commit>`); so geschehen bei „Server & Dienste“, der bis COPI-143 in `agents/agent-admin.yaml` stand.

Was `modul-einspielen` tut, in **einer** Transaktion:

1. YAML lesen und den Block gegen die Regeln oben prüfen (ohne Datenbank).
2. Ist der Text unverändert zur aktiven Version derselben Kennung (gleiche Prüfsumme) **und** die Herkunft dieselbe
   (oder nicht angegeben): Meldung **„unverändert"**, nichts wird angelegt. Gleicher Text mit neuer Herkunft ist eine
   neue Version (COPI-106): die View kann sich geändert haben, die Katalogprüfung läuft erneut. Die Prüfsumme geht über den **ganzen** eingespielten Text: wer die ganze Blueprint-YAML
   einspielt, bekommt auch nach einer Änderung außerhalb des Blocks (etwa `version`) eine neue Modul-Version mit
   gleichem Block — harmlos, und die Registry zeigt so, aus welcher Fassung der Blueprint sie stammt.
3. Die View (und eine Verlaufs-View aus `uebersicht.verlauf`) gegen den Katalog prüfen (existiert, Pflichtspalten mit Typ, deklarierte Spalten, `text_intern`).
4. Eine neue Version anlegen (je Kennung fortlaufend ab 1), die bisher aktive deaktivieren, die neue aktivieren.

Scheitert ein Schritt, bleibt die bisher aktive Version aktiv. Exit-Codes: `0` eingespielt oder unverändert, `1`
abgelehnt (Grund auf stderr), `2` falsche Bedienung.

**Manifest statt Block (ab Cockpit 1.9; die Felder stehen in [Modul-Manifest](modul-manifest.md#einspielen)).** Trägt die Eingabe den obersten Schlüssel `manifest: 1`, liest
`modul-einspielen` sie als Modul-Manifest: Schema prüfen, dann `kern` (SemVer-Bereich) gegen die Version dieses Cockpits
halten (`COCKPIT_VERSION`, sonst `package.json`) — passt sie nicht, lautet die Meldung „Das Modul <kennung> braucht
Cockpit <bereich>, installiert ist <version>." Ein Manifest braucht in 1.9 eine `ansicht` (Module ohne Seite kommen mit
Cockpit 2); ein Manifest mit `code` wird abgelehnt ([Module mit Code](modul-manifest.md#module-mit-code)). Gespeichert wird der `ansicht`-Block als `block`, das geprüfte Manifest
in `cockpit.modul.manifest`, der ganze Text als `block_roh` (Prüfsumme über das ganze Dokument); die Katalogprüfung der
View und die Versionszählung je Kennung sind unverändert. `module-auflisten` nennt je Modul das Format (`Block` oder
`Manifest <version>`).

## Posteingang: `posteingang:` (optional, COPI-112)

Ein Modul, dessen Zeilen Nachrichten sind (etwa die Mails des Moduls Kommunikation), meldet sie für den **Posteingang**
an: das Badge rechts oben auf jeder Seite zählt ungelesene Zeilen mit, das Panel zeigt sie mit Titel, Anriss und Link,
und unter „Nachrichten" steht das Modul als **Postfach** neben Assistent und Team (`/chat/postfach/<kennung>`, jüngste
zuerst). Die Modulseite unter `/module/<kennung>` bleibt, wie sie ist.

```yaml
cockpit:
  # … wie oben …
  spalten:
    - { name: zusammenfassung, label: "Worum es geht" }
    - { name: eingang, label: "Eingang", format: zeitpunkt }
  posteingang: { anriss: zusammenfassung, zeit: eingang }
```

| Feld | Regel | Bedeutung |
| --- | --- | --- |
| `anriss` | eine deklarierte Spalte, kein `langtext` | Der Text unter dem Titel (die ersten 140 Zeichen, eine Zeile). Der Titel ist die Pflichtspalte `titel`. |
| `zeit` | eine deklarierte Spalte im Format `zeitpunkt`; in der View **Typ `timestamp with time zone`** (beim Einspielen und vor jedem Lesen geprüft) | Danach wird sortiert und „neu" bestimmt. |

**Gelesen** wird je Konto im Cockpit festgehalten, nie in der Fachtabelle (Migration 0036): eine Zeile ist gelesen,
sobald ihre Detailseite offen war oder jemand „Alle als gelesen" gewählt hat. Was beim ersten Laden des Posteingangs
schon in der View steht, gilt als gelesen — ein neues Konto beginnt nicht mit dem ganzen Bestand. Wer das Modul nicht
sehen darf (`rollen`), sieht seine Zeilen weder im Badge noch in der Zahl, und das Postfach ist für ihn die neutrale 404.

## Hauptnavigation: `navigation: haupt` (optional, COPI-121)

Ein Modul, das man täglich braucht (etwa die Akquise), steht mit `navigation: haupt` als **eigener Eintrag** in der
Hauptnavigation: seit der Seitennavigation (COPI-259) steht jedes Modul mit seinen Menüeinträgen in seiner Gruppe; das Feld
beeinflusst dort nichts mehr und bestimmt nur noch den Zielpfad der Posteingang-Einträge (Detailseite statt Postfach).
Sichtbar ist der Eintrag nur für Rollen, die das Modul sehen dürfen (`rollen`).

Trägt das Modul zusätzlich `posteingang:`, steht am Eintrag die Zahl seiner ungelesenen Zeilen. Diese Zeilen zählen dann
**nicht mehr** an „Nachrichten", und das Modul steht dort nicht als Postfach; Einträge im Posteingang im Kopf führen
direkt auf die Detailseite des Moduls. Das Badge im Kopf zählt weiter alles.


## Rückweg

Eingespielte Versionen sind **unveränderlich und werden nie gelöscht** (Nachweis: wer hat wann was eingespielt). Einen
Befehl „Version zurücksetzen" gibt es deshalb nicht — zurück geht es nach vorn:

- **Auf eine frühere Fassung zurück:** den früheren Block (z. B. aus dem vorherigen Commit von `agent-blueprints`)
  erneut einspielen. Das wird eine neue Version mit dem alten Inhalt; die fehlerhafte bleibt als Nachweis stehen.
- **Modul vor dem Betreuer verbergen:** Das entscheidet der Betriebs-Admin unter Verwaltung → Betreuung („Betreuer-Zugriff"),
  ohne neue Version. Ein Fachmodul nur für den Betreuer gibt es seit COPI-134 nicht mehr.
- **View kaputt oder falsch:** View korrigieren (`CREATE OR REPLACE VIEW`). Bis dahin zeigt die Seite den neutralen
  Hinweis, nie falsche Daten.

Ein Modul ganz abzuschalten ist noch nicht vorgesehen; ein Ticket, wenn es gebraucht wird.

## Checkliste: Modul anbinden

1. View `cockpit.v_modul_<name>` mit `id`, `titel`, `status`, `aktualisiert_am` (Typen genau wie oben) schreiben.
2. Für Kundenrollen: nur Tabellen als Quelle, kein `text_intern`, nur `kundensichtbar`e Befunde.
3. Block in die Agent-Blueprint-YAML (`cockpit:`), `kennung`, `menuename`, `view`, `spalten`, `rollen`, `eingriffe: []`.
4. View anlegen, Block einspielen, `module-auflisten` prüfen.
5. Im Cockpit mit jeder freigegebenen Rolle und mit einer nicht freigegebenen ansehen (die muss eine 404 bekommen).
6. Optional Karten auf der Übersicht: `uebersicht:` mit `kurztext` (deklarierte Spalte) und, für die Bänder, eine
   Verlaufs-View (`id`, `zeitpunkt`, `status`, dieselben Regeln) — vor dem Block anlegen.
7. Optional Kacheln statt Liste auf der Modulseite: `darstellung: kacheln`. Ohne eigene Verlaufs-View (Schritt 6)
   entfällt dort nur der Block „Letzte 7 Tage", die Kacheln erscheinen trotzdem.
8. Optional Messwerte (COPI-83): `wert numeric` (+ `einheit text`, `wert_max numeric`, `wert_warnung numeric`) in
   der Modul-View, `wert numeric` in der Verlaufs-View — Typen genau, für Kundenrollen nur sichtbare Daten.
9. Statt Zeilen mit Zustand Summen über einen Zeitraum: `ansicht: kennzahlen` (COPI-98) — eigene View mit `tag date`
   und `wert numeric`, siehe „Ansichtstyp Kennzahlen". Die Schritte 1, 6, 7 und 8 gelten dann nicht.
10. Optional Posteingang (COPI-112): `posteingang:` mit `anriss` (deklarierte Spalte) und `zeit` (deklarierte Spalte,
    `format: zeitpunkt`, in der View `timestamptz`), siehe „Posteingang". Braucht Cockpit ab v0.12.0.
11. Optional Anhänge (COPI-110): eigene View mit `id`, `vorgang_id`, `dateiname`, `groesse`, `inhalt` (siehe „Anhänge"),
    vor dem Block anlegen, dann `anhaenge:` im Block. Braucht Cockpit ab v0.16.0.