# Module

[Zurück zum Handbuch](../README.md)

## Module (Epic E5, COPI-78)

Drei Seiten, alle **nur lesend**, für die aktiven Module der Registry (`cockpit.modul`, COPI-77): **`GET /module`**
zeigt die für die Rolle sichtbaren Module als Liste ihrer Menünamen; **`GET /module/:kennung`** die Zeilen der
Modul-View (Pflichtspalten `titel` als Zeilentext, `status` als Punkt + Wort, `aktualisiert_am` formatiert); **`GET
/module/:kennung/:id`** eine einzelne Zeile mit allen deklarierten Spalten und ihrem Label. Die vollständige
Vertragsdoku des `cockpit:`-Blocks — Felder, Pflichtspalten, Regeln für die View, Einspielen und Rückweg — steht in
[`docs/modul-vertrag.md`](../../modul-vertrag.md) (COPI-79); hier steht nur, was die drei Seiten selbst tun.

### Module hinzufügen (COPI-261)

Unter **Verwaltung → Module** sehen Sie die installierten Module mit Version und Herkunft und fügen neue hinzu. Den Eintrag
sieht, wer Module installieren darf: der Betriebs-Admin und der Betreuer. Eigene Rollen können dieses Recht nicht bekommen.

Dafür muss auf dem Server der **Installer** laufen (Betreuer-Handbuch,
[Ersteinrichtung](../betreuer/ersteinrichtung.md#installer-einrichten-freiwillig)). Die Seite sagt, woran Sie sind:

| Anzeige | Bedeutung |
| --- | --- |
| „Der Installer ist verbunden.“ | Sie können Module hinzufügen. |
| „Der Installer meldet sich nicht.“ | Er läuft nicht oder noch mit einer älteren Version. Fragen Sie Ihren Betreuer. |
| „… der Installer nicht eingerichtet …“ | Diese Instanz nutzt ihn nicht. Alles andere arbeitet wie bisher. |

![Verwaltung → Module](../bilder/admin-module-desktop.png)

So fügen Sie ein Modul hinzu:

1. **Modul hinzufügen** wählen, die Adresse des öffentlichen Repos auf github.com und die Version eingeben, **Paket prüfen**. Haben Sie eine Lizenz und hat Ihr
   Betreuer die [private Modulquelle](../betreuer/ersteinrichtung.md#private-modulquelle-mit-lizenzschlüssel) eingerichtet, geht hier
   auch deren Adresse; das Feld nennt sie.
2. Warten. Die Seite lädt sich selbst neu und zeigt dann Name, Version, Herausgeber, Lizenz, Commit, Quelle, die Rechte
   (bei einem Update sind neue markiert), Einstellungen, Agenten, Views und die Migrationen im Paket. Name, Herausgeber und
   Lizenz sind Angaben des Pakets; das Cockpit prüft sie nicht.
3. Eine **Sicherung** der Datenbank anlegen. Das macht Ihr Betreuer am Server ([Anleitung](../betreuer/sicherung.md)).
4. **Installation beantragen.** Die Anmeldung darf dafür höchstens 15 Minuten alt sein. Steht der Freigabemodus für Module
   auf „Direkt installieren“, heißt der Knopf „Freigeben und installieren“ und der Installer beginnt sofort.

**Wer bei Rückfrage freigibt.** Steht der Freigabemodus für Module auf „Rückfrage“ (auch „Automatisch installieren“ zählt
so), installiert der Installer erst, wenn ein **Agent** den Antrag freigibt: einer, der Modul-Installationen abholt
(`GET /intern/eingriffe?art=modul-installieren`) und bei Ihnen zurückfragt. **Ohne einen solchen Agenten wartet der Antrag,
bis ihn jemand zurückzieht.** Dann muss der Modus auf „Direkt installieren“ stehen: Verwaltung → Updates, Reiter „Module“,
„Freigabe von Updates“. Umstellen kann das der Betreuer. Ein schon gestellter Antrag behält die Rückfrage: ziehen Sie ihn zurück
und lassen Sie das Paket neu prüfen.

![Ein geprüftes Modul vor dem Installieren](../bilder/admin-modul-pruefung-desktop.png)

**Fremde Quellen** (alles außerhalb von `github.com/Stefan39/` und der privaten Modulquelle) installiert nur ein Betriebs-Admin, und nur mit dem Häkchen
„Ich vertraue dieser Quelle“: Die Datenbank-Skripte des Moduls laufen auf Ihrer Instanz, und seine Views könnten lesen, was andere
installierte Module anzeigen. Auf der Betreiber-Instanz darf das auch der Betreuer.

Danach zeigt dieselbe Seite den Stand: wartet auf Freigabe, freigegeben, wird installiert, installiert (mit dem Weg zum
Modul) oder fehlgeschlagen mit dem Grund. Solange der Antrag auf die Freigabe wartet (oder direkt freigegeben ist und noch
nicht begonnen hat), können Sie ihn zurückziehen. Je Modul gibt es nur einen offenen Antrag, Installation oder Update.

**Bringt das Modul eigenen Code mit,** sagt die Prüfseite das unter „Eigener Code“:

| Anzeige | Bedeutung |
| --- | --- |
| „… Die Signatur ist gültig. …“ | Das Paket stammt vom Herausgeber des Cockpits und wurde nicht verändert. Sie können es installieren. |
| „… aus einer fremden Quelle … auch Zugangsdaten. …“ | Der Code läuft ohne Schranke im Cockpit. Installieren Sie ihn nur, wenn Sie dem Herausgeber wirklich vertrauen, und setzen Sie dann das Häkchen „Ich vertraue diesem Herausgeber.“ Ohne Häkchen entsteht kein Antrag, und es gilt nur für diese eine Version: Bei jedem Update entscheiden Sie neu. |
| ein Grund statt der Angaben, etwa zur Signatur oder zur Erlaubnis | Das Paket ist abgelehnt und lässt sich nicht installieren. Fremde Quellen mit Code muss erst Ihr Betreuer auf dem Server erlauben. |

Manche Module bringen nur eigene Seiten mit und keine eigenen Daten. Die Prüfseite nennt dann keinen Datenbankbereich, keine
Views und keine Migrationen; wer das Modul sieht, steht wie sonst bei „Sichtbar für“. Ein Update kann aus so einem Modul keines mit
deklarierter Ansicht machen und umgekehrt. Läuft der Code eines solchen Moduls nicht, sagt seine Seite „Sein Code ist nicht geladen“;
den Grund nennt Verwaltung → Module.

Steht auf der Prüfseite „Dieses Modul liest die Daten der Entwicklungs-Pipeline.“, bekommt der Code des Moduls die Jobs, ihren
Verlauf, Freigaben, Anbieter, Verbrauch und Kalkulation zum Lesen. Seiten, die davon etwas zeigen, sieht nur, wer die Technik sehen
darf (Betreuung und Betreiber); alle anderen bekommen „Seite nicht gefunden“.

Bei Installation und Update startet das Cockpit kurz neu und ist für einige Sekunden nicht erreichbar. Die Prüfseite wartet so lange und lädt sich danach selbst neu. Ohne JavaScript kann dabei eine Fehlerseite stehen bleiben; laden Sie die Seite dann nach einer Minute neu.
Fertig ist die Installation erst, wenn es mit dem neuen Code läuft. Klappt das nicht, gilt nach wenigen Minuten wieder die vorige
Version, und die Seite nennt den Grund. Steht dort, dass die Views schon die neuen sind, installieren Sie die vorige Version noch
einmal: Das stellt ihre Views wieder her.

Bestätigt wird immer die **neueste Prüfung** eines Moduls, und jede nur einmal. Nach einem Fehlschlag oder dem Zurückziehen
lassen Sie das Paket neu prüfen (**Neu prüfen**). Prüfen Sie eine Version, die schon unverändert installiert ist, sagt die
Seite das; noch einmal installieren stellt ihre Views und Rechte wieder her.

**Was ein Modul lesen kann.** Es schreibt nur in seinem eigenen Bereich der Datenbank, und die eigenen Daten des Cockpits
kann es nicht lesen. Die installierten Module teilen sich aber die Leserolle für ihre Views: Ein böswilliges Modul könnte
lesen, was andere installierte Module anzeigen. Für ein Modul mit eigenem Code gilt diese Trennung nicht: Es läuft im Cockpit und
könnte alles lesen, was das Cockpit lesen kann.

Ein Modul, das eingespielt wurde, ohne Quelle im Manifest, lässt sich nicht durch ein Paket ersetzen.

**Kaputtes Modul.** Passt die gespeicherte Beschreibung eines Moduls nicht zum Cockpit, steht es unter „Installierte Module“ mit
„Das Manifest dieses Moduls ist ungültig.“ Ersetzen lässt es sich weiter: Paket prüfen und installieren. Die Prüfseite kann dann
nicht mit dem installierten Stand vergleichen und markiert keine Rechte als neu.

### Lizenz: Kauf und Miete (COPI-261)

Ein Modul aus der privaten Modulquelle ist gekauft oder gemietet. Was gilt, steht in Ihrer Lizenzdatei; das Cockpit zeigt es unter
**Verwaltung → Module** je Modul in der Zeile „Lizenz“:

| Anzeige | Bedeutung |
| --- | --- |
| „Gekauft.“ | Das Modul läuft ohne Ende. |
| „Gemietet.“ | Die Miete läuft. |
| „Miete endet am …“ | Gekündigt; bis dahin ist bezahlt. |
| „Miete endete am … Ab dem … ruht das Modul.“ | 14 Tage Nachfrist. |
| „Die Lizenz konnte seit dem … nicht geprüft werden. Ab dem … ruht das Modul.“ | Seit mindestens 30 Tagen wurde die Datei nicht gelesen. Fragen Sie Ihren Betreuer. |

Die Datei wird alle 6 Stunden gelesen; **Jetzt prüfen** im Abschnitt „Lizenz“ holt das sofort nach, etwa nach einer Verlängerung.
Dort steht auch, wann zuletzt gelesen wurde und warum es gerade nicht geht. Eine Störung ändert am Stand nichts.

**Ein gemietetes Modul ruht** ab dem 15. Tag nach dem Mietende oder wenn die Lizenz 60 Tage lang nicht geprüft werden konnte.
Gekaufte Module ruhen nie. Solange es ruht:

- Seine eigenen Seiten, Formulare, Knöpfe (Übernehmen, Freigeben, Entscheiden, Beauftragen, Erfassen) und Widgets sind aus; wer sie
  aufruft, liest: „Die Mietzeit dieses Moduls ist am … abgelaufen. Ihre Daten bleiben erhalten und lesbar. Zum Verlängern wenden Sie
  sich an …“.
- Liste und Detailseiten bleiben lesbar, Menü und Rechte ändern sich nicht, die Agenten liefern weiter. Es wird nichts gelöscht.
- Updates des Moduls werden abgelehnt.

Schon vorher steht auf der Modulseite, wann die Miete endet. In der Glocke steht „Miete eines Moduls“, bei jedem, der Module
installieren darf: wenn ein Ende eingetragen ist, sieben Tage vor dem Ruhen und beim Ruhen. Nach einer Verlängerung genügt
**Jetzt prüfen**; das Modul läuft ohne Neustart wieder.

### Läuft der Code eines Moduls? (COPI-261)

Bei einem Modul mit eigenem Code nennt **Verwaltung → Module** unter „Eigener Code“ den Stand:

| Anzeige | Bedeutung | Was Sie tun |
| --- | --- | --- |
| „Code läuft“ | alles in Ordnung | nichts |
| „Code nicht geladen: …“ | Das Cockpit konnte den Code nicht starten; dahinter steht der Grund. | Das Modul noch einmal prüfen lassen und installieren. Hilft das nicht, geben Sie den Text an Ihren Betreuer. |
| „Code abgeschaltet“ | Entweder hat Ihr Betreuer den Code aller Module auf dem Server abgeschaltet, oder das Cockpit hat es nach drei Abstürzen in fünf Minuten selbst getan. Welches von beiden, steht darunter. | Nach Abstürzen eine korrigierte Version des zuletzt geänderten Moduls installieren, sonst den Betreuer fragen. |

Solange der Code nicht läuft, fehlen die Menüeinträge des Moduls. Seine Daten bleiben, und das Cockpit samt der übrigen Module arbeitet
weiter. Scheitert der Code beim Start des Cockpits oder schaltet es ihn ab, steht in der Glocke „Modul mit Code gestört“, bei jedem, der
Module installieren darf; je Grund einmal, und sie verschwindet von selbst, sobald der Code wieder läuft oder das Modul keinen mehr hat.
Fehlt der Code auf dem Server ganz, etwa weil das Modulverzeichnis entfernt wurde, meldet die Glocke nichts: Dann steht es nur unter
„Eigener Code“. Unter [Kanäle](kanaele.md) können Sie sich die Meldung auch schicken lassen.

### Module einrichten (COPI-261)

Unter **Verwaltung → Module** führt **Einrichten** zu den Einstellungen eines Moduls und zu seinen
[Agenten](#agenten-einrichten-copi-261); das Modul selbst legt fest, welche es
gibt. Ändern darf sie, wer Module installieren darf (Betriebs-Admin und Betreuer). Den Weg gibt es für jedes Modul mit
Manifest; hat es keine Einstellungen, sagt die Seite „Dieses Modul hat keine Einstellungen.“

- **Speichern** übernimmt nur, was Sie geändert haben. Ist ein Feld falsch ausgefüllt, wird nichts gespeichert und die
  Seite nennt das Feld.
- **Arten:** Text (eine Zeile, höchstens 500 Zeichen), Adresse (nur `https://`, ohne Zugangsdaten), Zahl (Dezimalstellen mit
  Komma, ohne Tausenderpunkt), Auswahl, Schalter und Secret.
- **Zurücksetzen:** Leeren Sie das Feld, gilt wieder der Standard des Moduls, falls es einen hat.
- **Schalter:** Hat das Modul einen Standard, ist der Schalter ein Häkchen; ist er gesetzt, führt „Auf den Standard
  zurücksetzen“ zurück. Ohne Standard wählen Sie „Ja“ oder „Nein“; „Bitte wählen“ heißt nicht gesetzt.
- **Gleichzeitiges Bearbeiten:** Hat sich seit dem Öffnen der Seite eine Einstellung dieses Moduls oder seine Version
  geändert, wird nichts gespeichert. Die Seite zeigt die geltenden Werte; prüfen Sie sie und speichern Sie noch einmal.
- **Fehlende Pflichtangaben** halten das Modul nicht an. Die Modulliste zeigt „Einstellungen fehlen“ und nennt sie, die
  Seite „Modul einrichten“ ebenso.
- **Secrets** (etwa ein API-Schlüssel) werden verschlüsselt gespeichert und nie wieder angezeigt. Ein leeres Feld behält den
  Wert; entfernt wird er mit „Gespeicherten Wert entfernen“. Zum Setzen oder Entfernen darf die Anmeldung höchstens 15
  Minuten alt sein. Ohne den Schlüssel der Instanz (`COCKPIT_SCHLUESSEL`) lässt sich kein Secret speichern. Genutzt wird der
  Wert erst von Modulen mit eigenem Code; Agenten bekommen ihn nicht.
- Ändert eine neue Version des Moduls ein Feld so, dass Ihr Wert nicht mehr passt (etwa eine Möglichkeit der Auswahl
  entfällt), gilt er als nicht gesetzt.
- **Erlaubte Link-Domains** (ab Cockpit 2.10): Manche Module fragen, wohin ihre Links führen dürfen, etwa nach dem
  Ticketsystem. Tragen Sie Domains wie `atlassian.net` ein, mehrere durch Komma getrennt, ohne `https://`, Pfad oder `*`;
  Subdomains gelten mit. Höchstens 20 Domains; eine Domain mit Umlauten tragen Sie in der ASCII-Form (Punycode) ein, etwa
  `xn--mller-kva.example` für `müller.example`. Ohne Wert und ohne Standard des Moduls bleiben Adressen reiner Text, und
  Aufträge an ein anderes Modul, deren Ergebnis dorthin verlinken würde, werden nicht angeboten: Statt des Knopfs nennt die
  Karte den Grund. Schon gestellte Aufträge behalten ihre Domains.

Im Protokoll steht, welche Einstellung welches Moduls geändert wurde, nie der Wert.

### Agenten einrichten (COPI-261)

Manche Module bringen Agenten mit, etwa Workflows für n8n. Sie laufen außerhalb des Cockpits. Die Seite **Modul einrichten** zeigt
je Agent, was zu tun ist (ab Cockpit 2.10):

1. **Vorlage herunterladen** und beim Agenten einspielen. **Bei n8n:** Der Import trägt oft vorhandene, falsche Zugänge ein, auch
   ohne Warnzeichen. Prüfen Sie vor dem ersten Lauf an jedem Knoten den Zugang. Steht statt des Downloads „Diese Vorlage liegt
   nach dem nächsten Update des Moduls hier.“, wurde das Modul vor Cockpit 2.10 installiert. „Vorlagen gibt es nur bei Modulen aus
   einem Paket.“ steht bei einem von Hand eingespielten Modul.
2. **Token erzeugen.** Das Cockpit zeigt es **genau einmal**; tragen Sie es gleich beim Agenten ein. Haben Sie es verloren,
   widerrufen Sie es und erzeugen Sie ein neues. Es gilt nur für dieses Modul.
3. **Datenbank:** Schreibt der Agent in die Datenbank, nennt die Seite seine Rolle und den Befehl, mit dem Ihr Betreuer auf dem
   Server ein Passwort setzt.
4. **Stand prüfen,** nachdem der Agent einmal gelaufen ist:

| Anzeige | Bedeutung |
| --- | --- |
| Kein Token | Für diesen Agenten gibt es kein gültiges Token. |
| Noch nicht gemeldet | Es gibt eines, aber der Agent hat es noch nie benutzt. |
| Verbunden, zuletzt vor … | Der Agent hat sein Token in den letzten 24 Stunden benutzt. |
| Meldet sich nicht, zuletzt vor … | Seit mehr als 24 Stunden keine Anfrage. Läuft der Agent seltener, ist das in Ordnung. |

„Verbunden“ sagt nur, dass sich der Agent mit seinem Token gemeldet hat, nicht, ob er richtig arbeitet.

**Token wechseln:** Ein weiteres Token widerruft das bisherige nicht. Erzeugen Sie ein neues, tragen Sie es beim Agenten ein und
widerrufen Sie dann das alte. **Widerrufen** gilt sofort und endgültig. Nennt eine neue Version des Moduls einen Agenten nicht
mehr, stehen seine Token unter „Token ohne Agenten“, bis Sie sie widerrufen.

**Wer das darf:** Ein Token erzeugen kann der Betriebs-Admin immer. Die Betreuung kann es bei technischen Modulen, bei
Fachmodulen nur mit Ihrer Freigabe „Lesen und entscheiden“ (Verwaltung → Betreuung). Die Anmeldung darf dafür höchstens 15
Minuten alt sein, und jedes neue Token meldet das Cockpit den Betriebs-Admins per Mail. Token sehen (Name und Zeiten, nie das
Token selbst) und widerrufen kann jeder, der Module installieren darf, auch ohne Freigabe: Das nimmt nur Zugriff weg. Vertritt die
Betreuung Sie auf Zeit, braucht sie für ein Token trotzdem die Freigabe.

**Freigabe senken:** Nehmen Sie der Betreuung die Freigabe für ein Modul, gelten die Token seiner Agenten weiter, auch die von der
Betreuung erzeugten; sonst blieben laufende Agenten stehen. Verwaltung → Betreuung zeigt beim Modul, wie viele gelten. Widerrufen
Sie hier, was nicht mehr gelten soll.

Bevor ein Modul abgeschaltet wird, widerrufen Sie seine Token. Danach zeigt die Verwaltung sie nicht mehr; ein Token kann dann zwar
nichts mehr lesen oder ändern, gilt aber wieder, sobald das Modul wieder aktiv ist. Auf dem Server widerruft es Ihr Betreuer
([Befehle](../betreuer/befehle.md)).

### Demo-Modul „Eingang" (COPI-88)

Das erste Fachmodul im Pilot, hier als neutrales Demo: die Nachrichten an einen Assistenten, je eingegangener Nachricht
von einem Menschen eine Zeile mit der Triage des Assistenten. Dateien in `docs/demo/`:

- `fach/eingang/0001_vorgang.sql` — die **Fachtabelle** `eingang.vorgang` im eigenen Schema (nicht `cockpit`), als
  Fachmigration 0001 (COPI-107, siehe unten). Kein Text, nur Absender, Betreff, Eingang, Zuordnung, Zusammenfassung,
  Vorschlag, Anhangnamen und der Stand (`neu` → `entwurf` → `freigegeben` → `gesendet` / `erledigt`). `DELETE` weist ein
  eigener Trigger ab; dieselbe Message-ID kommt nur einmal an. Es schreibt der Workflow des Assistenten, nie das Cockpit.
- `v_modul_eingang.sql` — `neu`/`entwurf` gelb, alles danach grün; die Anhang-View `v_modul_eingang_anhaenge.sql`.
- `fach/eingang/0002_text.sql` bis `0005_frist.sql` — der **Nachrichtentext** (`text`, höchstens 10.000 Zeichen, und
  `text_gekuerzt`, COPI-103), der Antwortentwurf, die Anhänge und die Aufbewahrungsfristen.
- `eingang.cockpit.yaml` — Liste und Detail, Übernehmen und Antwort freigeben, nur Betreuer und Betriebs-Admin; der Text
  als `format: langtext` (eigener Abschnitt „Nachricht“ nur auf der Detailseite, Vertrag: „Langtext“).

`./dev demo` spielt die Fachmigrationen ein (`docs/demo/fach/<schema>/`, vor den Views) und vier Beispielnachrichten.
Absender, Betreff und Triage sind Fremdtext bzw. KI-Text über Fremdtext: die Seiten maskieren sie und verlinken nichts
(`test/freigabe-datenbank.test.ts`, `test/modul-anhaenge-datenbank.test.ts`).

### Fachmigrationen (COPI-107)

Fachtabellen ändert der Einrichter, nie das Cockpit und (vorerst) nie ein Agent (Empfehlung Alex zu COPI-106). Damit
das nachvollziehbar bleibt: je Fachschema ein Ordner `fach/<schema>/` mit Dateien `NNNN_<beschreibung>.sql`. Jede ist
eine Transaktion, bucht sich in `<schema>._migration` (Version, Herkunft aus `fach.herkunft`, Zeit, Rolle) und bricht ab,
wenn sie schon gebucht ist. Eingespielt wird in Nummernfolge, Gebuchtes übersprungen: lokal von
`scripts/dev/fach-migrationen.ts`, auf dem Server von `agent-blueprints/sql/fach-migrieren.sh`. Ein Block nennt mit
`fach: { schema, mindestens }` die Version, die er braucht; `modul-einspielen` lehnt ihn sonst ab
(`src/module/fach-migration.ts`). Die Regeln (nur hinzufügen, nie löschen) stehen im Vertrag,
[`docs/modul-vertrag.md`](../../modul-vertrag.md#fachmigrationen-fach-optional-copi-107). Tests:
`test/fach-migration-datenbank.test.ts`.

### Kennzahlen statt Zeilen (COPI-98)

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
Preise mit Staffel nach Prompt-Länge (Haiku 5.5 über 100.000 Tokens, COPI-223) sind eigene Zeilen in `cockpit.preis` mit `prompt_ab`;
es gilt die höchste passende Staffel.

Drei Felder im Block machen aus Summen eine Auswertung (Kern 2.5.0). Das Bild zeigt sie am Beispiel-Modul „Kundengewinnung"
(`docs/beispiele/kundengewinnung.cockpit.yaml`) mit erfundenen Zahlen:

![Kennzahlen-Seite mit Quoten-Kacheln, Trichter, Balkendiagramm und Vergleichstabelle je Standort](../bilder/modul-kennzahlen-desktop.png)

- **Quoten** (`quoten`, COPI-265): eigene Kacheln wie „Kosten pro Lead", gerechnet als Summe durch Summe über den Zeitraum,
  mit dem Wert des Zeitraums davor. Fehlt der Nenner oder ist er 0, steht „–". Spalten, die nur zum Rechnen dienen, blendet
  `verborgen: true` aus.
- **Trichter** (`trichter`, COPI-271): zwei bis sechs Spalten als Stufen, ab der zweiten mit dem Anteil der Stufe davor.
- **Vergleichstabelle** (`tabelle: true` an der Aufteilung mit `filter: true`, COPI-272): eine Zeile je Wert mit allen Spalten
  und Quoten, zuletzt „Alle". Ein Klick auf den Namen filtert die ganze Seite, die Tabelle entfällt dann.

Die Regeln und Grenzen stehen im Vertrag, [`docs/modul-vertrag.md`](../../modul-vertrag.md). `./dev demo` spielt das Modul ein.

### Kacheln statt Liste (COPI-82)

Mit `darstellung: kacheln` im Block (Standard `liste`, nur bei `ansicht: liste-detail`) zeigt `GET
/module/:kennung` ein Kartenraster statt der Liste — freigegebener Entwurf „Module › Server & Dienste": Kopf mit
Pfad („Module / <Menüname>") und „Stand: …", Filter-Chips ohne Skript (`?status=gruen|gelb|rot`, mit der Anzahl
**aller** Zeilen je Zustand), je Kachel Kürzel/Titel/Status, die deklarierten Spalten außer `titel`/`status`/
`aktualisiert_am`, ein 7-Tage-Band (28 Sechs-Stunden-Eimer) mit Verfügbarkeit — nur mit `uebersicht.verlauf`
(COPI-81), sonst entfällt der Block ganz — und eine Fußzeile mit `aktualisiert_am`. Kartenrahmen (Hauch-Grund +
Rand-Token bei Rot/Gelb), Kürzel und Band sind dieselben Bausteine wie das Dashboard der Übersicht
(`src/module/zeitraster.ts`: die Eimer-Rechnung mit Eimergröße/-anzahl als Parameter, `partials/dienst-kuerzel`,
`partials/band`), nur eine andere Kartenform, kein zweiter Code für dieselbe Rechnung. Die Detailseite bleibt
unverändert. Vertragsdoku: `docs/modul-vertrag.md`, Abschnitt „Darstellung der Modulseite". Getestet in
`test/modul-kacheln-rechnung.test.ts` (reine Funktionen) und `test/modul-kacheln-datenbank.test.ts` (die Seite
gegen eine echte Datenbank).

Mit Messwert (COPI-83) zeigt die Kachel den aktuellen Wert rechts im Kopf, über dem (dann schmaleren) 7-Tage-Band eine
7-Tage-Kurve mit Tageskürzeln, „min. … · max. …" und — nur bei `wert_warnung` — einer gestrichelten Warnlinie.
Derselbe Code wie die Dashboard-Karte (`src/module/messwert-kurve.ts`), nur Zeitfenster und Maße sind Parameter.
Die optionalen Spalten prüft der Katalog genau (`wert text` wird abgelehnt, Fehlen ist erlaubt), vor jedem Lesen
erneut. Getestet in `test/messwert-kurve.test.ts` und `test/modul-messwert-datenbank.test.ts`.

- **Eine Regel für alles, was nicht verraten werden soll** (`src/module/sichtbarkeit.ts`, `modulZugriffErlaubt`):
  Sitzung und zweiter Faktor wie bei jeder anderen Seite, dazu die Rolle des Kontos in `block.rollen`. Der Betreuer
  sieht ein technisches Modul (`art: betrieb`) immer, ein Fachmodul nur mit dem Zugriff, den der Kunde freigibt
  (COPI-134, siehe „Betreuer-Zugriff auf Fachmodule"). Eine unbekannte oder ungültige Kennung, ein inaktives Modul, eine Rolle ohne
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
- **Moduldaten werden nie automatisch verlinkt und immer escaped** (dieselbe Regel wie bei Gästeinhalten im Chat,
  JAC-577): sie kommen aus einer Fach-View, nicht aus dem Cockpit selbst.
- Ein durchgespieltes Beispiel (View, Block, Übereinstimmung mit `wachenZustand`) steht unter
  `docs/beispiele/v_modul_server_zustand.sql` und `docs/beispiele/server-zustand.cockpit.yaml`; seit COPI-81 mit
  `uebersicht:` und der Verlaufs-View `docs/beispiele/v_modul_server_zustand_verlauf.sql` (Karten auf der Übersicht,
  siehe „Dashboard aus Modul-Karten").

Getestet in `test/modul-sichtbarkeit.test.ts` und `test/modul-ansicht.test.ts` (die reinen Funktionen) sowie
`test/modul-seiten-datenbank.test.ts` und `test/modul-server-zustand-datenbank.test.ts` (die Seiten gegen eine
echte Datenbank: Rollen, Escaping, Injection, eine nachträglich veränderte View, die Sortierung, die
Übereinstimmung mit `wachenZustand`).

### Filter in der Liste (COPI-260)

Deklariert ein Modul `filter: [kanal, status]` (1–4 Textspalten aus `spalten`, nur bei `ansicht: liste-detail`), steht
über der Liste bzw. den Kacheln je Spalte ein Auswahlfeld, dazu „Filtern“ und „Filter aufheben“. Der Filter steht in der
Adresse (`?f_kanal=mail`, `-` für „ohne Wert“), lässt sich also als Lesezeichen speichern, und bleibt beim Öffnen eines
Eintrags und beim Zurück erhalten. Regeln und Grenzen: `docs/modul-vertrag.md`, Abschnitt „Filter“. Ab Cockpit 2.6; `kern: ">=2.6.0"` angeben.

![Modulliste „Anfragen“, gefiltert nach dem Objekt „Ferienhaus A“: über der Liste das Auswahlfeld „Objekt“, der Knopf „Filtern“ und „Filter aufheben“, darunter zwei Anfragen](../bilder/modul-filter-desktop.png)

### Übernahme-Sperre (COPI-85)

Ein Mensch übernimmt einen Vorgang, und die Agenten antworten dort nicht mehr, bis er ihn zurückgibt. **Ein Vorgang ist
eine Zeile einer Modul-View** — (Modul-Kennung, `id`), kein eigenes Vorgangsmodell. Angeboten wird das nur in Modulen,
deren Block `eingriffe: [uebernehmen]` trägt (`docs/modul-vertrag.md`, Abschnitt „Übernahme").

- **Wirkt sofort,** nicht über `cockpit.eingriff` und die Freigabekette (Entscheidung Stefan): `POST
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

### Erfassen (COPI-260, ab Cockpit 2.1)

Mit `eingriffe: [erfassen]` und dem Abschnitt `erfassen:` (`docs/modul-vertrag.md`, Abschnitt „Erfassen") legen Menschen im
Cockpit neue Einträge an, etwa Ideen. Das Cockpit hält sie in `cockpit.erfassung` (Migration 0074, nie löschen,
unveränderlich bis auf Übernahme oder Verwerfen, nie beides); der Agent des Moduls holt sie ab und quittiert die Übernahme.

- **Zugang für den Agenten:** ein Token von der Seite [Modul einrichten](#agenten-einrichten-copi-261), oder auf dem Server
  `api-token-erzeugen --name <agent> --scope vorgang_lesen --scope modul_schreiben`. Das Recht
  `modul_schreiben` ist neu in 2.1 (Migration 0074); vor einem Rückweg unter 0074 müssen Zugänge mit diesem Recht
  widerrufen und ersetzt sein, sonst scheitert der Rückweg bewusst.
- **Verwerfen:** Als Betriebs-Admin sehen Sie auf der Modulseite neben Ihren eigenen auch die offenen Einträge der anderen
  und können jeden offenen Eintrag verwerfen (Protokoll `erfassung_verworfen`). Hängt ein Eintrag lange unter „Erfasst, wird
  übernommen", läuft meist der Agent nicht — erst dort nachsehen, dann verwerfen.
- **Modul deaktiviert:** Offene Einträge bleiben liegen, bis das Modul wieder aktiv ist; der Agent holt sie dann ab.
- **Wer erfassen darf:** jede Rolle, die das Modul sieht; mit `erfassen.recht` nur, wer das Modulrecht hat (Betriebs-Admin
  immer, Mitarbeiter über eine eigene Rolle, Abschnitt „Rollen").

### Beauftragen (COPI-260, ab Cockpit 2.6)

Mit `eingriffe: [beauftragen]` und dem Abschnitt `auftraege:` (`docs/modul-vertrag.md`, Abschnitt „Beauftragen") beauftragen Menschen
an einer Zeile die Fähigkeit eines anderen Moduls, das sie im Manifest unter `bietet` nennt. Das Cockpit hält den Auftrag in
`cockpit.auftrag` (Migration 0081, nie löschen, Inhalt unveränderlich, Übergänge nur vorwärts).

- **Zugang für den Agenten des Zielmoduls:** ein Token von der Seite [Modul einrichten](#agenten-einrichten-copi-261), oder auf dem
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
