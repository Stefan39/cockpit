# Module: Umsetzung

[Zurück zum Handbuch](../../README.md)

## Die drei Seiten

Drei Seiten, alle **nur lesend**, für die aktiven Module der Registry (`cockpit.modul`): **`GET /module`**
zeigt die für die Rolle sichtbaren Module als Liste ihrer Menünamen; **`GET /module/:kennung`** die Zeilen der
Modul-View (Pflichtspalten `titel` als Zeilentext, `status` als Punkt + Wort, `aktualisiert_am` formatiert); **`GET
/module/:kennung/:id`** eine einzelne Zeile mit allen deklarierten Spalten und ihrem Label. Die vollständige
Vertragsdoku des `cockpit:`-Blocks — Felder, Pflichtspalten, Regeln für die View, Einspielen und Rückweg — steht im
[Modul-Vertrag](../../../modul-vertrag.md); hier steht nur, was die drei Seiten selbst tun.

- **Eine Regel für alles, was nicht verraten werden soll** (`src/module/sichtbarkeit.ts`, `modulZugriffErlaubt`):
  Sitzung und zweiter Faktor wie bei jeder anderen Seite, dazu die Rolle des Kontos in `block.rollen`. Der Betreuer
  sieht ein technisches Modul (`art: betrieb`) immer, ein Fachmodul nur mit dem Zugriff, den der Kunde freigibt
  (siehe [Freigabe für die Betreuung](betreuung.md)). Eine unbekannte oder ungültige Kennung, ein inaktives Modul, eine Rolle ohne
  Zugriff und eine unbekannte `id` enden alle in derselben neutralen **404**, nicht in vier verschiedenen
  Antworten. Dieselbe Regel filtert auch die Liste unter `/module` und den Eintrag „Module" der Navigation.
- **Vor jedem Lesen erneut geprüft** (`src/module/liste-detail.ts`): eine View kann sich nach dem Einspielen per
  `CREATE OR REPLACE VIEW` verändert haben, ohne dass die Registry (die den Block speichert, nicht die View
  selbst) etwas davon weiß. Scheitert die erneute Katalogprüfung oder das Lesen selbst, zeigt die Seite **keine
  Daten**, sondern den neutralen Hinweis „Dieses Modul ist gerade nicht verfügbar." — mit `200`, wie jeder andere
  Leerzustand im Cockpit (Agenten, Meldungen, Übersicht); der Grund landet nur im Log, nie auf der Seite.
- **Bezeichner nur aus dem geprüften Block, immer über `escapeIdentifier`** (`pg`), Schema fest `cockpit`; Werte (die
  gesuchte `id`) ausschließlich als Parameter. Jede Abfrage läuft in einer eigenen `BEGIN READ ONLY`-Transaktion mit
  `SET LOCAL statement_timeout = '2s'` und `LIMIT 200` — eine langsame oder fehlerhafte Fach-View hält das Cockpit
  nie länger als zwei Sekunden auf.
- **Navigation ohne Cache:** die Menüeinträge eines Moduls stehen in seiner Gruppe, sobald es für die Rolle aktiv und sichtbar
  ist; ein deaktiviertes Modul fehlt in der Navigation.
  Berechnet wird das bei **jeder** Anfrage neu (`zugangLesenMitNavigation`), nie
  zwischengespeichert.
- **Moduldaten werden nie automatisch verlinkt und immer escaped** (dieselbe Regel wie bei Gästeinhalten im Chat): sie kommen aus einer Fach-View, nicht aus dem Cockpit selbst.
- Ein durchgespieltes Beispiel (View, Block, Übereinstimmung mit `wachenZustand`) steht unter
  `docs/beispiele/v_modul_server_zustand.sql` und `docs/beispiele/server-zustand.cockpit.yaml`; mit
  `uebersicht:` und der Verlaufs-View `docs/beispiele/v_modul_server_zustand_verlauf.sql` (Karten auf der Übersicht,
  siehe „Dashboard aus Modul-Karten").

Getestet in `test/modul-sichtbarkeit.test.ts` und `test/modul-ansicht.test.ts` (die reinen Funktionen) sowie
`test/modul-seiten-datenbank.test.ts` und `test/modul-server-zustand-datenbank.test.ts` (die Seiten gegen eine
echte Datenbank: Rollen, Escaping, Injection, eine nachträglich veränderte View, die Sortierung, die
Übereinstimmung mit `wachenZustand`).

## Demo-Modul „Eingang"

Ein Fachmodul als neutrales Demo: die Nachrichten an einen Assistenten, je eingegangener Nachricht
von einem Menschen eine Zeile mit der Triage des Assistenten. Dateien in `docs/demo/`:

- `fach/eingang/0001_vorgang.sql` — die **Fachtabelle** `eingang.vorgang` im eigenen Schema (nicht `cockpit`), als
  Fachmigration 0001 (siehe unten). Kein Text, nur Absender, Betreff, Eingang, Zuordnung, Zusammenfassung,
  Vorschlag, Anhangnamen und der Stand (`neu` → `entwurf` → `freigegeben` → `gesendet` / `erledigt`). `DELETE` weist ein
  eigener Trigger ab; dieselbe Message-ID kommt nur einmal an. Es schreibt der Workflow des Assistenten, nie das Cockpit.
- `v_modul_eingang.sql` — `neu`/`entwurf` gelb, alles danach grün; die Anhang-View `v_modul_eingang_anhaenge.sql`.
- `fach/eingang/0002_text.sql` bis `0005_frist.sql` — der **Nachrichtentext** (`text`, höchstens 10.000 Zeichen, und
  `text_gekuerzt`), der Antwortentwurf, die Anhänge und die Aufbewahrungsfristen.
- `eingang.cockpit.yaml` — Liste und Detail, Übernehmen und Antwort freigeben, nur Betreuer und Betriebs-Admin; der Text
  als `format: langtext` (eigener Abschnitt „Nachricht“ nur auf der Detailseite, Vertrag: „Langtext“).

`./dev demo` spielt die Fachmigrationen ein (`docs/demo/fach/<schema>/`, vor den Views) und vier Beispielnachrichten.
Absender, Betreff und Triage sind Fremdtext bzw. KI-Text über Fremdtext: die Seiten maskieren sie und verlinken nichts
(`test/freigabe-datenbank.test.ts`, `test/modul-anhaenge-datenbank.test.ts`).

## Fachmigrationen

Fachtabellen ändert der Einrichter, nie das Cockpit und (vorerst) nie ein Agent. Damit
das nachvollziehbar bleibt: je Fachschema ein Ordner `fach/<schema>/` mit Dateien `NNNN_<beschreibung>.sql`. Jede ist
eine Transaktion, bucht sich in `<schema>._migration` (Version, Herkunft aus `fach.herkunft`, Zeit, Rolle) und bricht ab,
wenn sie schon gebucht ist. Eingespielt wird in Nummernfolge, Gebuchtes übersprungen: lokal von
`scripts/dev/fach-migrationen.ts`, auf dem Server von `agent-blueprints/sql/fach-migrieren.sh`. Ein Block nennt mit
`fach: { schema, mindestens }` die Version, die er braucht; `modul-einspielen` lehnt ihn sonst ab
(`src/module/fach-migration.ts`). Die Regeln (nur hinzufügen, nie löschen) stehen im
[Modul-Vertrag](../../../modul-vertrag.md#fachmigrationen-fach-optional). Tests:
`test/fach-migration-datenbank.test.ts`.

## Kennzahlen statt Zeilen

Mit `ansicht: kennzahlen` zeigt `GET /module/:kennung` Summen über einen Zeitraum statt Zeilen mit Zustand —
freigegebener Entwurf „Kennzahlen-Seite KI-Verbrauch": Zeitraum-Chips ohne Skript (`?zeitraum=heute|7|30|monat|vormonat`,
ohne Angabe 30 Tage), die Kennzahlen mit Vergleich zum Zeitraum davor, ein Balkendiagramm des Hauptwerts je Tag
(Inline-SVG mit Textalternative, ohne `style`), Aufteilungen mit Anteil (eine davon als Filter, `?filter=<wert>`),
der Block „Wie belastbar sind die Zahlen?" und Warnzeilen aus einer Hinweis-View. Das Cockpit **rechnet** hier über
der Fach-View (`sum`, `GROUP BY`, `src/module/kennzahlen-lesen.ts`), deshalb prüft die Katalogprüfung den Typ jeder
deklarierten Spalte. Eine Detailseite und Eingriffe gibt es nicht (neutrale 404). Mit `uebersicht:` meldet das Modul
eine Karte an: Hauptwert des laufenden Monats, Vormonat, die letzten 30 Tage; sie trägt keinen Zustand und zählt nicht
in Zustandsband und Kennzahlen des Dashboards. Erstes Modul: „KI-Verbrauch" (`docs/beispiele/ki-verbrauch.cockpit.yaml`)
über den Tageswerten `cockpit.verbrauch_tag`, Kosten in Euro. `./dev demo` spielt es mit 35 Tagen Beispielverbrauch ein.
Preise mit Staffel nach Prompt-Länge (Haiku 5.5 über 100.000 Tokens) sind eigene Zeilen in `cockpit.preis` mit `prompt_ab`;
es gilt die höchste passende Staffel.

Drei Felder im Block machen aus Summen eine Auswertung (Kern 2.5.0). Das Bild zeigt sie am Beispiel-Modul „Kundengewinnung"
(`docs/beispiele/kundengewinnung.cockpit.yaml`) mit erfundenen Zahlen:

![Kennzahlen-Seite mit Quoten-Kacheln, Trichter, Balkendiagramm und Vergleichstabelle je Standort](../../bilder/modul-kennzahlen-desktop.png)

- **Quoten** (`quoten`): eigene Kacheln wie „Kosten pro Lead", gerechnet als Summe durch Summe über den Zeitraum,
  mit dem Wert des Zeitraums davor. Fehlt der Nenner oder ist er 0, steht „–". Spalten, die nur zum Rechnen dienen, blendet
  `verborgen: true` aus.
- **Trichter** (`trichter`): zwei bis sechs Spalten als Stufen, ab der zweiten mit dem Anteil der Stufe davor.
- **Vergleichstabelle** (`tabelle: true` an der Aufteilung mit `filter: true`): eine Zeile je Wert mit allen Spalten
  und Quoten, zuletzt „Alle". Ein Klick auf den Namen filtert die ganze Seite, die Tabelle entfällt dann.

Die Regeln und Grenzen stehen im [Modul-Vertrag](../../../modul-vertrag.md). `./dev demo` spielt das Modul ein.

## Kacheln statt Liste

Mit `darstellung: kacheln` im Block (Standard `liste`, nur bei `ansicht: liste-detail`) zeigt `GET
/module/:kennung` ein Kartenraster statt der Liste — freigegebener Entwurf „Module › Server & Dienste": Kopf mit
Pfad („Module / <Menüname>") und „Stand: …", Filter-Chips ohne Skript (`?status=gruen|gelb|rot`, mit der Anzahl
**aller** Zeilen je Zustand), je Kachel Kürzel/Titel/Status, die deklarierten Spalten außer `titel`/`status`/
`aktualisiert_am`, ein 7-Tage-Band (28 Sechs-Stunden-Eimer) mit Verfügbarkeit — nur mit `uebersicht.verlauf`, sonst entfällt der Block ganz — und eine Fußzeile mit `aktualisiert_am`. Kartenrahmen (Hauch-Grund +
Rand-Token bei Rot/Gelb), Kürzel und Band sind dieselben Bausteine wie das Dashboard der Übersicht
(`src/module/zeitraster.ts`: die Eimer-Rechnung mit Eimergröße/-anzahl als Parameter, `partials/dienst-kuerzel`,
`partials/band`), nur eine andere Kartenform, kein zweiter Code für dieselbe Rechnung. Die Detailseite bleibt
unverändert. Vertragsdoku: `docs/modul-vertrag.md`, Abschnitt „Darstellung der Modulseite". Getestet in
`test/modul-kacheln-rechnung.test.ts` (reine Funktionen) und `test/modul-kacheln-datenbank.test.ts` (die Seite
gegen eine echte Datenbank).

Mit Messwert zeigt die Kachel den aktuellen Wert rechts im Kopf, über dem (dann schmaleren) 7-Tage-Band eine
7-Tage-Kurve mit Tageskürzeln, „min. … · max. …" und — nur bei `wert_warnung` — einer gestrichelten Warnlinie.
Derselbe Code wie die Dashboard-Karte (`src/module/messwert-kurve.ts`), nur Zeitfenster und Maße sind Parameter.
Die optionalen Spalten prüft der Katalog genau (`wert text` wird abgelehnt, Fehlen ist erlaubt), vor jedem Lesen
erneut. Getestet in `test/messwert-kurve.test.ts` und `test/modul-messwert-datenbank.test.ts`.

## Filter in der Liste

Deklariert ein Modul `filter: [kanal, status]` (1–4 Textspalten aus `spalten`, nur bei `ansicht: liste-detail`), steht
über der Liste bzw. den Kacheln je Spalte ein Auswahlfeld, dazu „Filtern“ und „Filter aufheben“. Der Filter steht in der
Adresse (`?f_kanal=mail`, `-` für „ohne Wert“), lässt sich also als Lesezeichen speichern, und bleibt beim Öffnen eines
Eintrags und beim Zurück erhalten. Regeln und Grenzen: `docs/modul-vertrag.md`, Abschnitt „Filter“. Ab Cockpit 2.6; `kern: ">=2.6.0"` angeben.

![Modulliste „Anfragen“, gefiltert nach dem Objekt „Ferienhaus A“: über der Liste das Auswahlfeld „Objekt“, der Knopf „Filtern“ und „Filter aufheben“, darunter zwei Anfragen](../../bilder/modul-filter-desktop.png)

## Übernahme-Sperre

Ein Mensch übernimmt einen Vorgang, und die Agenten antworten dort nicht mehr, bis er ihn zurückgibt. **Ein Vorgang ist
eine Zeile einer Modul-View** — (Modul-Kennung, `id`), kein eigenes Vorgangsmodell. Angeboten wird das nur in Modulen,
deren Block `eingriffe: [uebernehmen]` trägt (`docs/modul-vertrag.md`, Abschnitt „Übernahme").

- **Wirkt sofort,** nicht über `cockpit.eingriff` und die Freigabekette: `POST
  /module/:kennung/:id/uebernehmen` schreibt eine Zeile in `cockpit.vorgang_sperre` (Migration 0030) samt Protokoll
  `vorgang_uebernommen` in einer Transaktion. **Die Agenten fragen ab** (`GET /intern/vorgaenge/sperre`, Recht
  `vorgang_lesen`); das Cockpit schickt ihnen nichts. Kein automatischer Ablauf; der Gast merkt nichts.
- **Wer:** übernehmen darf jede Rolle, die das Modul sieht (`modulZugriffErlaubt`). **Zurückgeben** (`POST
  …/zurueckgeben`, Protokoll `vorgang_zurueckgegeben`, Ziel: wer übernommen hatte) darf, wer übernommen hat, dazu
  Betriebs-Admin und Betreuer immer; ein anderer Mitarbeiter sieht das Band, aber keinen Knopf, und bekommt `403`.
  Zurückgeben geht auch, wenn das Modul den Eingriff inzwischen nicht mehr anbietet.
- **Genau einer gewinnt:** ein partieller Unique-Index hält höchstens eine aktive Sperre je Vorgang; `INSERT … ON
  CONFLICT DO NOTHING` entscheidet gleichzeitige Übernahmen in der Datenbank. Wer verliert, sieht „Dieser Vorgang wurde
  bereits von <Name> übernommen." Nach der Rückgabe ist eine neue Übernahme eine neue Zeile; eine Sperre ist nach der
  Anlage bis auf die einmalige Rückgabe unveränderlich (Trigger) und wird nie gelöscht.
- **Prüfungen vor jeder Änderung:** Sitzung und zweiter Faktor, Zugriff auf das Modul und die Rolle frisch aus der
  Datenbank; **CSRF** zweifach (Herkunft Pflicht, dazu eine signierte Bestätigung je Konto, Modul, Vorgang und Aktion,
  zehn Minuten — abgelaufen führt ohne Änderung zurück auf die Detailseite); die Zeile muss in der View existieren. Eine
  unbekannte Kennung oder `id`, ein Modul ohne den Eingriff und eine Rolle ohne Zugriff enden in derselben neutralen 404.
- **Oberfläche** (Entwurf „Übernahme"): auf der Detailseite der Knopf „Übernehmen" mit Hinweis bzw. das Band in der
  Akzentfarbe (`role="status"`, Schloss, „Von <Name> übernommen seit <Zeit>", ggf. „Zurückgeben"); in Liste, Kacheln
  und Dashboard-Karten die Marke „übernommen · <Vorname>". Der Name kommt aus dem Konto (gelöscht: „ehemaliges Konto"),
  nie die E-Mail, immer escaped. Neues Farb-Token `accent-rand` (Light/Dark) für den Rand des Bands.
- **Lokal ausprobieren:** `./dev demo` legt das Demo-Modul „Anfragen" (`demo-anfragen`) mit vier Gästeanfragen an —
  Fachtabelle im Schema `demo`, nur lokal (`scripts/dev/demo-anfragen.ts`, nie im Image, nie in einer Migration).
  `./dev vorschau` legt dazu ihr Vorschau-Konto an, damit „Übernehmen" dort geht.

Getestet in `test/vorgang-sperre-datenbank.test.ts` (Tabelle und Speicher: Unique, Unveränderlichkeit, nie löschen,
CHECK, zehn gleichzeitige Übernahmen → genau eine, Rückgaberechte, Protokoll), `test/vorgang-sperre-seiten-datenbank.test.ts`
(Routen und Oberfläche: Tor, CSRF, Eingriff, Rolle, unbekannte `id`, Escaping), `test/intern-vorgaenge-datenbank.test.ts`
(Agenten-API) und `test/layout.test.ts` (Band, Knopf und Marke ohne Inline-Stil).

## Erfassen

Mit `eingriffe: [erfassen]` und dem Abschnitt `erfassen:` (`docs/modul-vertrag.md`, Abschnitt „Erfassen") legen Menschen im
Cockpit neue Einträge an, etwa Ideen. Das Cockpit hält sie in `cockpit.erfassung` (Migration 0074, nie löschen,
unveränderlich bis auf Übernahme oder Verwerfen, nie beides); der Agent des Moduls holt sie ab und quittiert die Übernahme.

- **Zugang für den Agenten:** ein Token von der Seite [Modul einrichten](#agenten-einrichten), oder auf dem Server
  `api-token-erzeugen --name <agent> --scope vorgang_lesen --scope modul_schreiben`. Das Recht
  `modul_schreiben` ist neu in 2.1 (Migration 0074); vor einem Rückweg unter 0074 müssen Zugänge mit diesem Recht
  widerrufen und ersetzt sein, sonst scheitert der Rückweg bewusst.
- **Verwerfen:** Als Betriebs-Admin sehen Sie auf der Modulseite neben Ihren eigenen auch die offenen Einträge der anderen
  und können jeden offenen Eintrag verwerfen (Protokoll `erfassung_verworfen`). Hängt ein Eintrag lange unter „Erfasst, wird
  übernommen", läuft meist der Agent nicht — erst dort nachsehen, dann verwerfen.
- **Modul deaktiviert:** Offene Einträge bleiben liegen, bis das Modul wieder aktiv ist; der Agent holt sie dann ab.
- **Wer erfassen darf:** jede Rolle, die das Modul sieht; mit `erfassen.recht` nur, wer das Modulrecht hat (Betriebs-Admin
  immer, Mitarbeiter über eine eigene Rolle, Abschnitt „Rollen").

## Beauftragen

Mit `eingriffe: [beauftragen]` und dem Abschnitt `auftraege:` (`docs/modul-vertrag.md`, Abschnitt „Beauftragen") beauftragen Menschen
an einer Zeile die Fähigkeit eines anderen Moduls, das sie im Manifest unter `bietet` nennt. Das Cockpit hält den Auftrag in
`cockpit.auftrag` (Migration 0081, nie löschen, Inhalt unveränderlich, Übergänge nur vorwärts).

- **Zugang für den Agenten des Zielmoduls:** ein Token von der Seite [Modul einrichten](#agenten-einrichten), oder auf dem
  Server `api-token-erzeugen --name <agent> --scope vorgang_lesen --scope modul_schreiben`. Der
  Agent des beauftragenden Moduls braucht zum Lesen der Ergebnisse nur `vorgang_lesen`.
- **Der Knopf fehlt:** Ist das Zielmodul eingespielt und aktiv, und nennt sein Manifest die Fähigkeit? Passt die Zeile zu `wenn`, und
  hat das Konto das `recht` des Auftrags? Steht auf der Karte „Nicht möglich, solange …“, fehlt unter „Einrichten“ die Einstellung mit den erlaubten Domains (`domains_aus`). Beim Einspielen meldet das Cockpit ein fehlendes Zielmodul nicht.
- **Ein Auftrag bleibt auf „Beauftragt" oder „In Arbeit":** meist läuft der Agent des Zielmoduls nicht, oder das Zielmodul ist
  deaktiviert (seine Abfragen bekommen dann `404`). Aufträge bleiben liegen und kommen nach dem Aktivieren wieder.
- **Das Zielsystem lehnt ab:** Die Karte bleibt auch dann auf „In Arbeit" stehen; beheben Sie die Ursache dort, der Agent versucht
  es erneut.
- **Die Zeile fällt aus der View:** Dann gibt es keine Detailseite und kein Zurückziehen; der offene Auftrag bleibt für den Agenten
  abholbar.
- **Quellmodul deaktiviert:** Neue Aufträge gibt es nicht, bestehende arbeitet das Zielmodul noch ab.
- **Wer beauftragen darf:** jede Rolle, die in dem Modul handeln darf; mit `recht` nur, wer das Modulrecht hat. Dieselben Personen
  können einen offenen Auftrag zurückziehen, auch einen fremden (Protokoll `auftrag_zurueckgezogen`).

## Installieren: Regeln im Einzelnen

Die Schritte in der Oberfläche beschreibt [Module](../../admin/module.md). Dahinter gilt:

- **Freigabe mit Rückfrage** („Automatisch installieren“ zählt bei Paketen genauso): Der Installer beginnt erst, wenn ein Agent den
  Antrag freigibt, der Installationen über `GET /intern/eingriffe?art=modul-installieren` abholt. Ohne ihn wartet der Antrag, bis
  ihn jemand zurückzieht. Der Modus steht im Antrag fest; ein späteres Umstellen ändert ihn nicht.
- **Fremde Quelle** ist alles außerhalb von `github.com/Stefan39/` und der privaten Modulquelle. Installieren darf sie nur ein
  Betriebs-Admin, auf der Betreiber-Instanz auch der Betreuer. Fremde Quellen mit Code muss zusätzlich der Server erlauben.
- **Bestätigt** wird immer die neueste Prüfung eines Moduls, jede nur einmal, mit [frischer Anmeldung](anmeldung.md#bestätigung-direkt-in-der-aktion).
  Je Modul gibt es nur einen offenen Antrag, Installation oder Update.
- **Zurückziehen** geht, solange der Antrag wartet, bei „direkt“ auch noch freigegeben und nicht begonnen.
- **Signatur und Häkchen:** Code vom Herausgeber des Cockpits braucht eine gültige Signatur. Das Häkchen „Ich vertraue diesem
  Herausgeber.“ gilt nur für diese eine Version; bei jedem Update wird neu gefragt.
- **Nur Seiten, keine Daten:** Bringt ein Modul keine eigenen Daten mit, nennt die Prüfseite keinen Datenbankbereich, keine Views und
  keine Migrationen. Ein Update kann aus so einem Modul keines mit deklarierter Ansicht machen und umgekehrt. Läuft sein Code nicht,
  sagt seine Seite „Sein Code ist nicht geladen“.
- **Pipeline-Daten:** „Dieses Modul liest die Daten der Entwicklungs-Pipeline.“ heißt, dass der Code Jobs, Verlauf, Freigaben,
  Anbieter, Verbrauch und Kalkulation lesen darf. Seiten, die davon etwas zeigen, verlangen das Recht „Technik sehen“.
- **Fertig** ist eine Installation erst, wenn das Cockpit mit dem neuen Code läuft. Sonst gilt nach wenigen Minuten wieder die vorige
  Version, und die Seite nennt den Grund. Sind die Views dann schon die neuen, stellt eine erneute Installation der vorigen Version
  ihre Views wieder her. Dasselbe gilt für eine unverändert installierte Version: Views und Rechte werden neu gesetzt.
- **Trennung der Daten:** Ein Modul schreibt nur in seinem Schema und liest die eigenen Daten des Cockpits nicht. Die Module teilen
  sich aber die Leserolle für ihre Views, ein böswilliges könnte also lesen, was andere anzeigen. Für ein Modul mit eigenem Code gilt
  die Trennung nicht: Es läuft im Cockpit und kann lesen, was das Cockpit lesen kann.
- **Ohne Quelle im Manifest** lässt sich ein eingespieltes Modul nicht durch ein Paket ersetzen.
- **Kaputte Zeile in der Registry:** Das Modul steht mit „Das Manifest dieses Moduls ist ungültig.“ in der Liste und lässt sich durch
  ein Paket ersetzen. Die Prüfseite kann dann nicht vergleichen und markiert keine Rechte als neu.

## Lizenz: Kauf und Miete

Der Stand kommt aus der Lizenzdatei der privaten Modulquelle, gelesen alle 6 Stunden (`src/module/lizenz.ts`).

- Eine Miete ruht ab dem 15. Tag nach dem Mietende (14 Tage Nachfrist) oder wenn die Datei 60 Tage lang nicht gelesen werden konnte;
  ab 30 Tagen warnt die Zeile „Lizenz“. Gekaufte Module ruhen nie.
- Solange ein Modul ruht, sind eigene Seiten, Formulare, Knöpfe und Widgets aus und Updates abgelehnt. Liste und Detailseiten bleiben
  lesbar, Menü und Rechte ändern sich nicht, die Agenten liefern weiter, gelöscht wird nichts.
- Das Ereignis „Miete eines Moduls“ entsteht, wenn ein Ende eingetragen ist, sieben Tage vor dem Ruhen und beim Ruhen, für alle mit
  dem Recht `module_installieren`. Schon vor dem Ruhen steht auf der Modulseite, wann die Miete endet. Nach einer Verlängerung läuft das Modul ohne Neustart wieder.

## Zustand des Codes

`src/module/code/zustand.ts` liefert die Zeile „Eigener Code“: „Code läuft“, „Code nicht geladen: …“ mit Grund oder „Code
abgeschaltet“. Abgeschaltet wird er für alle Module auf dem Server (`COCKPIT_CODE_AUS`) oder vom Cockpit nach drei Abstürzen in fünf
Minuten. Solange er nicht läuft, fehlen die Menüeinträge des Moduls, seine Daten bleiben.

Scheitert der Code beim Start oder wird er abgeschaltet, entsteht je Grund einmal das Ereignis „Modul mit Code gestört“, für alle mit
`module_installieren`; es verschwindet, sobald der Code wieder läuft oder das Modul keinen mehr hat. Fehlt der Code auf dem Server
ganz, etwa weil das Modulverzeichnis entfernt wurde, entsteht kein Ereignis; das steht nur unter „Eigener Code“.

## Einstellungen eines Moduls

- **Arten:** Text (höchstens 500 Zeichen), Adresse (nur `https://`, ohne Zugangsdaten), Zahl, Auswahl, Schalter und Secret. Ein
  Schalter mit Standard ist ein Häkchen, ohne Standard eine Auswahl aus „Ja“ und „Nein“.
- **Gleichzeitiges Bearbeiten:** Hat sich seit dem Öffnen eine Einstellung oder die Version geändert, wird nichts gespeichert.
- **Secrets** sind mit `COCKPIT_SCHLUESSEL` verschlüsselt; ohne ihn lässt sich keines speichern. Genutzt werden sie nur von Modulen
  mit eigenem Code, Agenten bekommen sie nicht. Setzen und Entfernen verlangt [frische Anmeldung](anmeldung.md#bestätigung-direkt-in-der-aktion).
- **Neue Version:** Passt ein gespeicherter Wert nicht mehr zum Feld, gilt er als nicht gesetzt.
- **Erlaubte Link-Domains** (ab Cockpit 2.10): höchstens 20, Subdomains gelten mit, Umlaute in ASCII-Form (Punycode), etwa
  `xn--mller-kva.example` für `müller.example`. Ohne Wert und ohne Standard bleiben Adressen reiner Text, und Aufträge, deren Ergebnis
  dorthin verlinken würde, werden nicht angeboten. Schon gestellte Aufträge behalten ihre Domains.
- Das Protokoll nennt Modul und Einstellung, nie den Wert.

## Agenten einrichten

- **Vorlagen** gibt es nur bei Modulen aus einem Paket, das ab Cockpit 2.10 installiert wurde; vorher eingespielte bekommen sie mit
  dem nächsten Update.
- **Token** gelten nur für ein Modul und erscheinen genau einmal; gespeichert ist der Hash. Ein weiteres widerruft das bisherige
  nicht. Nennt eine neue Version den Agenten nicht mehr, stehen seine Token unter „Token ohne Agenten“.
- **Verbunden** heißt nur, dass das Token in den letzten 24 Stunden benutzt wurde.
- **Erzeugen** darf der Betriebs-Admin immer, die Betreuung bei technischen Modulen, bei Fachmodulen nur mit der Freigabe „Lesen und
  entscheiden“, auch in der Vertretung. Sehen (Name und Zeiten) und widerrufen darf, wer `module_installieren` hat. Jedes neue Token
  löst eine Mail an die Betriebs-Admins aus.
- **Freigabe senken** widerruft keine Token.
- **Modul abschalten:** Vorher die Token widerrufen. Danach zeigt die Verwaltung sie nicht mehr; sie können dann nichts lesen oder
  ändern, gelten aber wieder, sobald das Modul wieder aktiv ist. Am Server widerruft sie `api-token-widerrufen`
  ([Befehle](../../betreuer/befehle.md)).

## Datum in Textfeldern

Besteht ein Textfeld genau aus einem Datum `2026-12-30`, zeigt das Cockpit `30.12.2026`, ebenso eine Spalte vom Typ `date`. Das gilt
in Detail, Liste, Kacheln, Kurztext, Anriss und Widgets; Filter, Suche, Sortierung und Links arbeiten mit dem Rohwert. Titel und
Marken bleiben, wie sie sind.
