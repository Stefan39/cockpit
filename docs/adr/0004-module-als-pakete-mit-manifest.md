# 0004 — Module als Pakete mit Manifest, Installation durch einen offenen Installer

- **Status:** angenommen, 15.12.2026 (COPI-258, Entscheidung Stefan); Nachträge 24.12.2026 und 25.12.2026 (COPI-261)
- **Bezug:** „Design Cockpit 2.0 (15.12.2026)", Abschnitte 4 und 6; [ADR 0002](0002-freigabe-direkt.md), [ADR 0003](0003-update-automatisch.md); [Modul-Manifest](../modul-manifest.md)
- **Ändert:** die Leitplanken „Modulseiten sind deklariert, nicht programmiert", „Cockpit schreibt keine Fachtabellen", „Registry lebt in der Datenbank" und „Updates nur durch den Admin-Agenten mit `cockpit-update`" (siehe unten); die Fachmodul-Freigabe per Server-Kommando

## Kontext

Bisher ist ein Modul ein `cockpit:`-Block mit einer SQL-View: eine Seite, deklariert, ohne Code. Cockpit 2.0 braucht mehr
von einem Modul: Menüeinträge und Navigationsgruppe, Widgets für die Übersicht, Einstellungen, eigene Rechte,
Agenten-Vorlagen, Ereignisse für Glocke und Kanäle und auf Dauer auch eigene Seiten mit Formularen. Dafür braucht es eine
Form, in der ein Modul sich vollständig beschreibt, und einen Weg, Module zu installieren, ohne dass der einzige
öffentlich erreichbare Dienst Code nachlädt.

## Entscheidung

**Reihenfolge (Weg 3):** erst der Vertrag (Manifest-Format und Registry; heutige Blöcke werden darauf abgebildet), dann
die Oberfläche gegen die Registry, dann Referenzmodule, zuletzt Installer und Code-Module. Die erste Etappe (Cockpit 1.9)
ist unsichtbar, aber ohne Wegwerfarbeit.

**Installation, Variante A (offener Installer).** Ein Klick im Cockpit ist ein Antrag in `cockpit.eingriff`
(`art: modul-installieren`). Ein externer, offener Installer (Apache-2.0) liest die freigegebenen Anträge aus der
Datenbank, löst Kern und Module zu einem Build auf, baut das Image und startet den Cockpit-Container neu. Das Cockpit
lädt nur das Manifest, nie den Code.

**Das Modul ist ein Paket mit Manifest** ([`docs/modul-manifest.md`](../modul-manifest.md)). Zwei Klassen:

- *Deklarativ*: Manifest, Ansichten, Migrationen. Wirkt wie bisher ohne Image-Neubau (Registry in der Datenbank).
- *Mit Code*: eigene Routen, Formulare, Widget-Renderer. Braucht Installer und Image-Neubau.

**Rechte für Modulcode (ab Cockpit 2.x).** Eigene Seiten und Formulare, auch mit `POST`; CSRF, Sitzung, zweiter Faktor und
Rechteprüfung stellt der Kern. Ein Modul läuft mit einer eigenen Datenbank-Login-Rolle (eigenes Passwort, eigener Pool,
kein `SET ROLE`), die nur in das eigene Schema schreibt und weder `cockpit.*` noch fremde Modulschemata sieht. Kernfunktionen
(Antrag stellen, Meldung, Benachrichtigung, Protokoll, Einstellungen lesen) erreicht es nur über eine Kern-API im Prozess.
Schema und Migrationen legt ausschließlich der Installer an, mit Zugangsdaten, die nur er hat; das Cockpit führt nie
Modul-SQL aus.

**Wo der Installer läuft.** Als eigener Container in jeder Instanz, Teil der mitgelieferten Compose-Datei, ohne
öffentlichen Port, mit Docker-Socket und Datenbank-Admin-Zugang. Er fragt freigegebene Anträge ab, kein Aufruf von außen.
Der Docker-Zugriff liegt damit an einer Stelle, die nicht von außen erreichbar ist.

**Freigabe.** Wie bei Updates: Rückfrage, direkt oder automatisch. „Automatisch" gilt nicht für die Erstinstallation und
nicht für fremde Quellen. Major-Versionen des Kerns und von Modulen werden nie automatisch eingespielt (Ergänzung zu
[ADR 0003](0003-update-automatisch.md)). Schlägt Start oder Migration fehl, startet der Installer das vorige Image.

### Geänderte Leitplanken

| Bisher | Neu (gilt ab Cockpit 2.0; 1.9 kennt das Manifest bereits) |
| --- | --- |
| Modulseiten sind deklariert, nicht programmiert; fünf Ansichtstypen | Module sind Pakete mit Manifest; deklarierte Ansichten bleiben der einfache Fall, Code-Module sind erlaubt (eigene Routen auch mit `POST`, Schreiben nur im eigenen Schema über eine eigene Datenbankrolle). Neue deklarierte Ansichtstypen weiter erst „wenn zweimal gebraucht". |
| Cockpit schreibt keine Fachtabellen | Der Kern schreibt keine Fachtabellen; ein Modul schreibt nur in sein eigenes Schema. |
| Registry lebt in der Datenbank, Module wirken ohne Image-Wechsel | Gilt weiter für deklarative Module; Code-Module brauchen einen Image-Neubau durch den Installer. |
| Updates nur durch den Admin-Agenten mit `cockpit-update` | Updates und Installationen führt der offene Installer aus; der Admin-Agent nutzt ihn. Das Cockpit selbst lädt und führt weiterhin keinen Code nach. |
| Fachmodul-Freigabe per Server-Kommando auf der Betreiber-Instanz | Entfällt: der Betreiber hat dort beide Rollen (Betreuer und Betriebs-Admin). **Umgesetzt (COPI-259):** `COCKPIT_BETREIBER_INSTANZ=ja`, Befehl entfernt. |

Unverändert: kein Docker-Socket und kein SSH im Cockpit; nie löschen; Domain bei Anlage fest; Erststart-Token; Gästeinhalte
escapen; Betreuer nicht durch den Kunden vergebbar; Rohbefunde nur über den Koordinator an den Kunden; zweiter Faktor
oder Passkey Pflicht.

## Folgen

- Cockpit 1.9 liefert nur den Vertrag: Manifest-Schema, JSON-Schema, Registry, die Abbildung der Bestandsblöcke und
  `modul-einspielen` für Manifeste. Code-Module werden dort erkannt und mit Hinweis auf den Installer abgelehnt.
- Die Sicherheit der Installation hängt am Installer und an der Prüfung vor dem Bau (Quelle, Prüfsumme oder Herkunftsnachweis),
  nicht am Cockpit. Fremde Quellen bekommen eine deutliche Warnung und werden nur vom Betriebs-Admin installiert.
- Migrationen von Modulen brauchen ein `down` oder müssen rückwärtsverträglich sein, damit die Rücknahme trägt.
- Die Registry wird weiter pro Anfrage gelesen, nie zwischengespeichert.

## Verworfen

- **B: Das Cockpit lädt signierte Module zur Laufzeit selbst** — der einzige öffentlich erreichbare Dienst würde Code
  nachladen; eine Admin-Übernahme wäre eine Server-Übernahme.
- **C: Jedes Modul als eigener Container** — zu schwer für die Größe der Module.
- **Weg 1 (Fundament zuerst) und Weg 2 (Oberfläche zuerst)** — Weg 1 zeigt lange nichts Sichtbares, Weg 2 baut die
  Herkunft von Widgets und Menüs zweimal.

## Nachtrag 24.12.2026 (COPI-261, Etappe 4a: deklarative Module)

- **Das Manifest holt der Installer, nicht das Cockpit.** Oben steht „Das Cockpit lädt nur das Manifest“. Seit 4a lädt es
  auch das nicht: Es schreibt Adresse und Version in `cockpit.modul_pruefung`, der Installer holt das Paket, prüft es und
  trägt das Ergebnis ein. So braucht der öffentlich erreichbare Dienst keine Verbindung nach außen. Bestätigt werden Commit
  und Prüfsumme dieser Prüfung, nicht ein Name.
- **Rollen in der Datenbank.** `cockpit_installer` legt Rollen und Schemata an und ist kein Superuser; `<schema>_modul`
  besitzt das Schema des Moduls und meldet sich nur für einen Lauf an; `cockpit_leser` liest nur die im Manifest genannten
  Views; ein Agent mit eigener Datenbank bekommt `<schema>_agent`. Das Cockpit führt nie Modul-SQL aus.
- **Migrationen müssen rückwärtsverträglich sein, ein `down` gibt es nicht** (oben lässt beides zu). Scheitert ein Lauf,
  bleiben alte Views und altes Manifest aktiv, und ein neuer Lauf setzt an der offenen Migration an.
- **Freigabe:** Es gilt der Modus aus Verwaltung → Updates für Module; `automatisch` zählt bei Installationen als
  Rückfrage. In 4a hat der Installer weder Docker-Socket noch Port und baut kein Image.
- **Ein Installer zur Zeit:** Die Sperre ist `LOCK TABLE cockpit.installer_sperre`, keine Advisory-Sperre, denn die kann
  jede Datenbankrolle belegen.

## Nachtrag 24.12.2026 (COPI-261, Etappe 4b: Update-Prüfung und gebundene Token)

- **Die Update-Prüfung macht der Installer.** Er fragt alle 6 Stunden (nach einem Fehlschlag nach einer Stunde, auf
  „Jetzt prüfen“ sofort) die Tags der Quelle auf GitHub ab, ohne Token und ohne Angaben zur Instanz, und schreibt den Stand
  nach `cockpit.modul_quelle_stand`. Das Cockpit holt nichts aus dem Netz.
- **Installiert wird nie von selbst.** „Update prüfen“ legt eine gewöhnliche Prüfung an; Quelle und Version kommen aus dem
  Stand der Suche, nicht aus dem Formular.
- **Gebundene Token:** Ein Agent eines Moduls bekommt einen Zugang, der an Modul und Agent gebunden ist; die letzte Nutzung
  zeigt, ob er verbunden ist.

## Nachtrag 25.12.2026 (COPI-261, Etappe 4c: Module mit Code)

- **Modulcode kommt über ein gemeinsames Volume, nicht über einen Image-Bau.** Oben baut der Installer ein Image und startet den
  Container neu, dafür braucht er den Docker-Socket. Beides entfällt: Er legt den geprüften Code in ein Volume, das das Cockpit nur
  lesend einhängt, und schaltet eine Datei um. Ein kleiner Aufseher im Container des Cockpits startet es daraufhin neu. Kein Container
  bekommt den Docker-Socket, und das Cockpit holt weiterhin keinen Code aus dem Netz.
- **Rücknahme:** Statt des vorigen Images gilt wieder der vorige Stand des Codes, wenn das Cockpit mit dem neuen nicht läuft. Views und
  Manifest wechseln erst danach; Migrationen bleiben eingespielt. Scheitert der Lauf erst nach dem Wechsel der Views, geht nur der Code
  zurück, und der Antrag bittet darum, die vorige Version neu zu installieren.
- **Wer Code mitbringen darf:** Eigene Module brauchen eine Ed25519-Signatur des Herausgebers, fremde einen Eintrag in
  `COCKPIT_FREMDER_CODE` auf dem Server. Installer und Cockpit prüfen das unabhängig voneinander.
- **Freigabe heißt volles Vertrauen.** Dass ein Modul „weder `cockpit.*` noch fremde Modulschemata“ sieht, gilt für seine Datenbankrolle
  `<schema>_code`, nicht für den Prozess: Modulcode läuft ohne Sandbox im Cockpit und könnte dort alles lesen, was das Cockpit lesen kann.
- **Updates des Kerns** bleiben bei `cockpit-update`; der Installer tauscht kein Image.

## Nachtrag 25.12.2026 (COPI-261: Updates des Kerns auf Servern mit Docker Compose)

Die Tabelle oben sagt „Updates und Installationen führt der offene Installer aus“. Für das Image des Kerns gilt das nicht: Es tauscht
der Admin-Agent mit `cockpit-update` oder, auf Servern mit Docker Compose, das Skript `docker/cockpit-aktualisieren.sh`, je Instanz nur
einer von beiden ([Nachtrag zu ADR 0002](0002-freigabe-direkt.md)). Das Skript läuft auf dem Server, nicht in einem Container: Weder Cockpit noch Installer
bekommen den Docker-Socket. Es hält den Installer vor der Migration an und startet ihn danach mit demselben Image. Scheitert ein Update nach der
Migration, läuft das alte Cockpit auf der neueren Datenbank weiter, und der Installer ruht bis zum nächsten gelungenen Update.

## Nachtrag 25.12.2026 (COPI-261, Etappe 4d: Private Quelle mit Lizenzschlüssel)

- **Neben GitHub genau eine private Quelle je Instanz:** ein Server mit Forgejo 16 (`COCKPIT_PRIVATE_QUELLE`). Tag, Commit, Archiv,
  Prüfsumme und Paketprüfung sind dieselben; die Herkunft nennt den Host der Quelle. Ohne die neuen Werte ändert sich nichts.
- **Der Lizenzschlüssel `<kunde>:<zugang>` steht nur auf dem Server, beim Installer.** Er wird nicht in der Oberfläche eingegeben und
  steht in keinem Log, keiner Meldung und nicht in der Datenbank. An den Server geht nur `<zugang>`, als Kopf, nur an diesen Host
  über `https`, nach jeder Weiterleitung neu geprüft. Das Cockpit kennt nur die Adresse.
- **Jedes Paket aus der privaten Quelle braucht die Signatur des Herausgebers, auch ohne Code.** Wer den Server der Quelle übernimmt,
  kann so keine eigenen Skripte ausliefern. Als fremd gilt die Quelle deshalb nicht.
- **Ein Schlüssel je Kunde:** Er liest nur dessen Module und dessen Lizenzdatei. Forgejo 16 begrenzt einen Zugang dafür auf
  ausgewählte Repos; fehlt das Recht, antwortet es wie bei einem fehlenden Repo (404).

## Nachtrag 25.12.2026 (COPI-261, Etappe 4d: Kauf und Miete)

- **Die Lizenz steht in einer Datei je Kunde** (`lizenzen/<kunde>/lizenz.yaml` auf der privaten Quelle), gelesen nur vom Installer,
  nicht signiert. Ohne Eintrag wird nichts installiert.
- **Eine Störung ist nie ein Lizenzende.** 401, 403, 404, Netzfehler, kaputte Datei und fehlender Eintrag lassen den letzten Stand
  stehen; erst 60 Tage ohne gelesene Datei lassen eine Miete ruhen. Ein Kauf ruht nie.
- **Ruhen ist eine eigene Regel neben den Rechten** (`modulRuht`): Modulcode, Formulare, Aktionen und Widgets sind aus, Liste,
  Detail, Menü, Rechte und die Agenten-Schreibwege bleiben. Geprüft wird nach Sitzung und Sichtbarkeit je Anfrage.
- **Ein alter Stand führt nicht sofort zum Ruhen:** In der ersten Stunde nach einem Start mit altem Stand ruht nichts, bis ein Abruf
  gelingt. Die Stunde wird nicht gespeichert, weil ein Rückspielen sie sonst mit zurückspielen könnte; dafür verlängert jeder
  Neustart sie.
- **Kein Kopierschutz:** Wer die Datenbank oder das Image ändert, umgeht die Regel. Sie bildet den Vertrag ab, mehr nicht.
