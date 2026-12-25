# Das Modul-Manifest

Stand: 25.12.2026. Ab Cockpit 1.9 beschreibt ein Modul sich in **einer Datei**, dem
Manifest (üblicherweise `cockpit-modul.yaml` im Wurzelverzeichnis des Pakets). Das Manifest bündelt, was ein Modul dem
Cockpit gibt: Navigationsgruppe, Menüeinträge, Widgets für die Übersicht, Einstellungen, eigene Rechte, Agenten-Vorlagen,
Ereignisse, Fachmigrationen und optional den bisherigen `cockpit:`-Block als `ansicht` ([Modul-Vertrag](modul-vertrag.md)).

Das Schema steht als JSON-Schema im Kern: [`schema/cockpit-modul.schema.json`](../schema/cockpit-modul.schema.json).
Ein vollständiges Beispiel mit jedem Feld:
[`docs/beispiele/manifest/beispiel.cockpit-modul.yaml`](beispiele/manifest/beispiel.cockpit-modul.yaml). Mit dem
Kommentar `# yaml-language-server: $schema=…` in der ersten Zeile (wie im Beispiel) prüft ein Editor mit YAML-Sprachserver
das Manifest beim Schreiben.

Weicht der Code davon ab, ist das ein Fehler — im Code oder hier (Code: `src/module/manifest/schema.ts`).

## Strenge Prüfung

- **Unbekannte Felder werden abgelehnt**, auf jeder Ebene (wie beim Block). Ein Tippfehler ist ein Fehler, kein stilles
  Ignorieren.
- Fehlermeldungen sind deutsch und nennen Pfad und erwarteten Wert, z. B. `menue.0.pfad: erwartet: /module/beispiel, …`.
- **Keine Secrets im Manifest.** Eine Einstellung vom Typ `secret` darf keinen `standard` tragen; der Wert kommt zur
  Laufzeit vom Betreiber, nie aus dem Paket.
- Alle Listen sind Pflicht (auch leer): `menue`, `widgets`, `einstellungen`, `rechte`, `agenten`, `ereignisse`.

## Felder der obersten Ebene

| Feld | Pflicht | Regel | Bedeutung |
| --- | --- | --- | --- |
| `manifest` | ja | genau `1` | Fassung des Formats; unterscheidet ein Manifest von einem Block |
| `kennung` | ja | `^[a-z0-9][a-z0-9-]{0,62}$`, nicht `kern` | Eindeutige Kennung des Moduls; `kern` gehört dem Kern |
| `name` | ja | 1 bis 40 Zeichen | Anzeigename |
| `version` | ja | genaue SemVer-Version, z. B. `1.0.0` | Version des Pakets |
| `lizenz` | ja | 1 bis 60 Zeichen | Lizenz, z. B. `Apache-2.0` |
| `herausgeber` | ja | 1 bis 80 Zeichen | Wer das Modul herausgibt |
| `quelle` | nein | Adresse mit `https:` oder `git+https:` | Wo es das Modul gibt. Für den Installer Pflicht (siehe „Paketaufbau“) |
| `kern` | ja | gültiger SemVer-Bereich, z. B. `>=1.9.0` | Welche Kernversionen das Modul braucht |
| `art` | nein | `fach` (Standard) oder `betrieb` | Wie beim Block: Fachmodule sieht der Betreuer nur nach Freigabe, technische (`betrieb`) immer |
| `gruppe` | ja | Objekt, siehe unten | Vorgeschlagene Navigationsgruppe |
| `menue` | ja | Liste, siehe unten | Menüeinträge |
| `widgets` | ja | Liste, siehe unten | Widgets für die Übersicht |
| `einstellungen` | ja | Liste, siehe unten | Einstellungsfelder des Moduls |
| `rechte` | ja | Liste, siehe unten | Rechte, die das Modul neu einführt |
| `agenten` | ja | Liste, siehe unten | Agenten, die das Modul braucht |
| `ereignisse` | ja | Liste, siehe unten | Ereignisarten, die das Modul meldet |
| `bietet` | nein | bis zu 10 Einträge, siehe unten | Fähigkeiten, mit denen andere Module dieses beauftragen können (ab Cockpit 2.6) |
| `migrationen` | nein | relativer Pfad im Paket, höchstens 200 Zeichen, ohne `..`, ohne führenden `/`, ohne `\` | Verzeichnis mit den Fachmigrationen des eigenen Schemas |
| `ansicht` | ja, außer bei Modulen mit `code` ([ohne ansicht](#module-ohne-ansicht)) | ein `cockpit:`-Block ([Modul-Vertrag](modul-vertrag.md)) ohne den Schlüssel `cockpit:` | Die deklarierte Seite des Moduls; ihre `kennung` und ihre `art` (ohne Angabe `fach`) müssen denen des Manifests gleichen |
| `code` | nein | Objekt, siehe [Module mit Code](#module-mit-code) | Eigener Code des Moduls |

### `gruppe`

| Feld | Regel | Bedeutung |
| --- | --- | --- |
| `kennung` | `^[a-z0-9][a-z0-9-]{0,62}$` | Kennung der Navigationsgruppe, z. B. `akquise` |
| `name` | 1 bis 30 Zeichen | Anzeigename der Gruppe |

### `menue[]`

| Feld | Pflicht | Regel | Bedeutung |
| --- | --- | --- | --- |
| `kennung` | ja | `^[a-z0-9][a-z0-9-]{0,62}$`, je Liste eindeutig | Kennung des Eintrags |
| `text` | ja | 1 bis 40 Zeichen | Beschriftung |
| `pfad` | ja | `/module/<kennung>` oder darunter, jedes weitere Segment aus Kleinbuchstaben, Ziffern und `-` | Ziel; muss zum Modul gehören |
| `recht` | nein | Kernrecht oder in `rechte` deklariert | Wer den Eintrag sieht |
| `badge` | nein | Wahrheitswert | Ob der Eintrag eine Zählerplakette bekommt |

### `widgets[]`

| Feld | Pflicht | Regel | Bedeutung |
| --- | --- | --- | --- |
| `kennung` | ja | `^[a-z0-9][a-z0-9-]{0,62}$`, je Liste eindeutig | Kennung des Widgets |
| `titel` | ja | 1 bis 60 Zeichen | Titel auf der Übersicht |
| `groessen` | ja | `min` und `standard`, je eines von `1x1`, `2x1`, `3x1`, `1x2`, `2x2`, `3x2` (Breite x Höhe) | Rasterfelder; `standard` darf in Breite und Höhe nicht kleiner sein als `min`. Das Dashboard rechnet sie ×4 auf sein 12-Spalten-Raster um (Breite W → 4·W Spalten, Höhe H → 4·H Zeilen): `min` ist die kleinste Größe, auf die Nutzer das Widget ziehen können, `standard` die Größe beim Hinzufügen (`2x1` → 8 × 4) |
| `recht` | nein | Kernrecht oder in `rechte` deklariert | Wer das Widget sehen darf |
| `quelle` | ja | Objekt, siehe unten | Datenquelle, deklarativ über eine View |
| `einstellungen` | nein | Liste von Einstellungsfeldern (Regeln wie unten) | Einstellungen des einzelnen Widgets |

#### `widgets[].quelle`

| Feld | Pflicht | Regel | Bedeutung |
| --- | --- | --- | --- |
| `view` | ja | `^v_modul_[a-z0-9_]{1,55}$` | View mit den Spalten `titel`, `wert`, `einheit`, `hinweis`, `stand`; das Widget zeigt höchstens 6 Zeilen |
| `konto` | nein | Spaltenname wie im Block: `^[a-z_][a-z0-9_]{0,62}$` | Nur Zeilen, deren Spalte der E-Mail des angemeldeten Kontos gleicht (ab Cockpit 2.6) |
| `verweis` | nein | Spaltenname, Regel wie bei `konto` | Spalte mit der Zeilen-`id` des Moduls; die Zeile führt auf `/module/<kennung>/<id>` (ab Cockpit 2.6) |

- **`konto`:** Groß- und Kleinschreibung zählen nicht, sonst muss der Wert genau passen. Gefiltert wird in der Datenbank
  vor der Grenze von 6 Zeilen. Zeilen ohne Wert erscheinen nie; ohne passende Zeile zeigt das Widget „Keine Einträge für
  Sie.“. In der Ansicht als Rolle bleiben es die Zeilen der Person, die ansieht. `konto` ist eine Auswahl für das Widget,
  keine Zugriffssperre: Wer das Modul sieht, sieht auf dessen Seiten weiterhin alle Zeilen.
- **`verweis`:** Die Spalte liefert die `id`, unter der die View der `ansicht` die Zeile führt; das Modul braucht also
  Detailseiten, bei `ansicht: kennzahlen` wird `verweis` deshalb abgelehnt. Ohne Wert, mit `.` oder `..` oder mit mehr als 200 Zeichen bleibt die Zeile ohne Link.
- Fehlt eine der genannten Spalten in der View, zeigt das Widget den Fehlerzustand.
- Ein Manifest mit `konto` oder `verweis` lehnen ältere Kerne ab: `kern: ">=2.6.0"` angeben.

### `einstellungen[]`

| Feld | Pflicht | Regel | Bedeutung |
| --- | --- | --- | --- |
| `kennung` | ja | `^[a-z0-9][a-z0-9-]{0,62}$`, je Liste eindeutig | Kennung des Feldes |
| `label` | ja | 1 bis 80 Zeichen | Beschriftung |
| `typ` | ja | `text`, `url`, `zahl`, `auswahl`, `schalter`, `secret` | Art des Feldes |
| `pflicht` | nein | Wahrheitswert | Ob das Feld ausgefüllt sein muss |
| `standard` | nein | Text, Zahl oder Wahrheitswert; **nie** bei `secret`; bei `auswahl` eine der `optionen` | Vorgabewert |
| `optionen` | bei `auswahl` | 1 bis 50 Texte à 1 bis 80 Zeichen; **nur** bei `auswahl` | Auswahlmöglichkeiten |

Die Werte trägt man unter Verwaltung → Module → Einrichten ein (Recht `module_installieren`). Es gilt:

| `typ` | Wert |
| --- | --- |
| `text` | eine Zeile, höchstens 500 Zeichen, ohne Steuerzeichen |
| `url` | nur `https:`, ohne Zugangsdaten, höchstens 500 Zeichen |
| `zahl` | eine endliche Zahl |
| `auswahl` | eine der `optionen` |
| `schalter` | wahr oder falsch |
| `secret` | eine Zeile, höchstens 4000 Zeichen; verschlüsselt gespeichert und nie wieder angezeigt, Agenten bekommen es nicht |

Umgebende Leerzeichen werden entfernt; ein leerer Wert ist keiner. Es gilt der gespeicherte Wert, sonst der `standard`,
sonst fehlt er. Ein gespeicherter Wert oder `standard`, der nicht zum Typ oder zu den `optionen` passt (etwa `standard: "5"`
bei `zahl`), zählt nicht; so bleibt ein Modul nach einem Update mit geändertem Feld bedienbar. Fehlende Pflichtwerte halten
das Modul nicht an, die Oberfläche nennt sie. Ein `schalter` ohne passenden `standard` hat drei Zustände (nicht gesetzt,
ja, nein); mit `standard` ist er ein Häkchen. Eingetragen werden nur die `einstellungen` der obersten Ebene, nicht die der
Widgets.

#### Erlaubte Link-Domains aus einer Einstellung: `domains_aus`

Hängt von der Instanz ab, wohin ein Link führen darf (etwa das Ticketsystem des Betreibers), nennt eine Link-Spalte der
`ansicht` oder ein Eintrag in `auftraege[]` statt `domains` das Feld `domains_aus: <kennung einer Einstellung>`. Ab Cockpit
2.10; ein Manifest mit dem Feld lehnen ältere Kerne ab: `kern: ">=2.10.0"` angeben.

```yaml
einstellungen:
  - { kennung: ticketsystem, label: "Ticketsystem", typ: text, standard: atlassian.net }
ansicht:
  spalten:
    - { name: url, label: "Ticket", format: link, domains_aus: ticketsystem }
```

- Genau eines von `domains` und `domains_aus`. Die Einstellung steht in `einstellungen` der obersten Ebene und hat den Typ
  `text`; ein Block ohne Manifest kann `domains_aus` nicht verwenden.
- Ihr Wert ist eine Liste von Domains, durch Komma getrennt (`jira.firma.example, atlassian.net`), höchstens 20, ohne Schema,
  Port, Pfad oder `*`; Umlaut-Domains in der ASCII-Form (Punycode, `xn--…`); Groß- und Kleinschreibung ist gleich. Jede Domain erlaubt sich selbst und ihre Subdomains. Ein `standard`
  muss selbst eine solche Liste sein, sonst wird das Manifest abgelehnt.
- Ohne gültigen Wert (nichts gespeichert und kein `standard`) bleibt die Adresse Text, und der Knopf eines Auftrags wird nicht
  angeboten (die Karte nennt den Grund). Ein gespeicherter Wert, der keine Domain-Liste ist (etwa aus der Zeit vor einem Update des Moduls), zählt als nicht
  gesetzt. Ist die Einstellung Pflicht, nennt die Modulliste sie dann als fehlend.
- Eine Änderung wirkt sofort auf die Seiten. Ein schon gestellter Auftrag behält die Domains, die beim Klick galten.
- **Vor dem ersten Update auf eine Version mit `domains_aus` die Datenbank sichern:** Danach führt das ältere Cockpit-Image
  allein nicht mehr zurück ([Rückweg](installation.md#9-rückweg)).

### `rechte[]`

| Feld | Pflicht | Regel | Bedeutung |
| --- | --- | --- | --- |
| `kennung` | ja | `^[a-z][a-z0-9_]{0,40}$`, je Liste eindeutig, kein Kernrecht (z. B. `technik_sehen`) | Kennung des Rechts |
| `name` | ja | 1 bis 60 Zeichen | Anzeigename |
| `beschreibung` | ja | 1 bis 200 Zeichen | Was das Recht erlaubt |

Wo ein Manifest ein Recht nennt (`menue[].recht`, `widgets[].recht`, `ereignisse[].recht`), muss es ein Kernrecht sein
oder hier deklariert werden. Ein Recht an einem Eingriff der `ansicht` (`entscheidung.recht`, `erfassen.recht`, `auftraege[].recht`) muss hier deklariert sein; ein
Kernrecht gilt dort nicht.

**Wer ein Modulrecht hat** (ab Cockpit 2.1, COPI-260; vorher galt jedes Modulrecht mit dem sichtbaren Modul): nur für Module,
die das Konto sieht, und zwar

- der Betriebs-Admin jedes Modulrecht, ohne eigene Rolle;
- der Betreuer die Modulrechte der Betriebsmodule und der Fachmodule, deren Betreuer-Zugriff „Lesen und entscheiden" ist
  (bei „Lesen" keines). Eine Admin-Vertretung ändert daran nichts: die vertretende Person bleibt Betreuer;
- ein Mitarbeiter nur über eine eigene Rolle, die das Recht bündelt (`<modul>.<recht>`).

Ein Menüeintrag, ein Widget oder ein Ereignis mit Modulrecht erscheint nur Konten mit diesem Recht; ohne `recht` sieht ihn
jeder, der das Modul sieht. Die Ansicht als Rolle zeigt genau die Modulrechte der angesehenen Rolle, nie mehr als die eigenen.

### `agenten[]`

| Feld | Pflicht | Regel | Bedeutung |
| --- | --- | --- | --- |
| `kennung` | ja | `^[a-z0-9][a-z0-9_.-]{0,62}$`, je Liste eindeutig | Kennung des Agenten |
| `name` | ja | 1 bis 40 Zeichen | Anzeigename |
| `zweck` | ja | 1 bis 200 Zeichen | Wofür das Modul den Agenten braucht |
| `vorlagen` | nein | bis zu 20 relative Pfade im Paket, je höchstens 200 Zeichen, ohne `..`, ohne führenden `/`, ohne `\` | Vorlagedateien, z. B. n8n-JSON (siehe unten) |
| `datenbank` | nein | Wahrheitswert; `true` bei höchstens einem Agenten je Modul (ab Cockpit 2.8) | Der Agent bekommt die Datenbankrolle `<schema>_agent`. Ein Manifest mit dem Feld lehnen ältere Kerne ab: `kern: ">=2.8.0"` angeben |

**Vorlagen (ab Cockpit 2.10).** Der Installer legt die genannten Dateien ab, und die Seite „Modul einrichten“ bietet sie beim Agenten
zum Herunterladen an, unverändert. Jede muss im Paket liegen (Groß- und Kleinschreibung zählt), höchstens 1 MB groß und
Text in UTF-8 ohne U+0000 sein; sonst lehnt der Installer das Paket ab. Endet der Name auf `.n8n.json`, warnt die Seite vor
falschen Zugängen nach dem Import in n8n. Schreiben Sie keine Zugangsdaten in eine Vorlage.

### `ereignisse[]`

| Feld | Pflicht | Regel | Bedeutung |
| --- | --- | --- | --- |
| `kennung` | ja | `^[a-z0-9][a-z0-9-]{0,62}$`, je Liste eindeutig | Kennung der Ereignisart |
| `name` | ja | 1 bis 60 Zeichen | Anzeigename |
| `schwere` | ja | `info`, `achtung` oder `stoerung`; `sicherheit` ist dem Kern vorbehalten | Schwere der Meldung |
| `recht` | nein | Kernrecht oder in `rechte` deklariert | Wer das Ereignis sehen darf |

Der Agent eines Moduls löst diese Ereignisse über die Agenten-API aus (`POST /intern/ereignis`, Recht `modul_schreiben`, [Agenten-API](agenten-api.md)), solange das Modul aktiv ist; andere Schlüssel nimmt der Kern nicht an. Ein Ereignis der Schwere `achtung` oder `stoerung` steht 7 Tage in der Glocke, `info` geht nur an Kanäle und persönliche Wege. `daten.titel` (bis 120 Zeichen) ist der einzige Freitext. Einzelheiten: [Ereignisse auslösen und speichern](handbuch/entwickler/ereignisse.md).

### `bietet[]`

Optional, ab Cockpit 2.6 (COPI-260). Ein anderes Modul beauftragt eine Fähigkeit mit `an: <modulkennung>.<kennung>` in seinem
Abschnitt `auftraege:` ([Modul-Vertrag](modul-vertrag.md), „Beauftragen"). Der Knopf dort erscheint nur, solange dieses Modul aktiv
ist und die Fähigkeit nennt; abgeholt und erledigt werden die Aufträge vom Agenten dieses Moduls ([Agenten-API](agenten-api.md),
„Aufträge").

| Feld | Pflicht | Regel | Bedeutung |
| --- | --- | --- | --- |
| `kennung` | ja | `^[a-z0-9][a-z0-9-]{0,62}$`, je Liste eindeutig | Kennung der Fähigkeit, etwa `anlegen` |
| `name` | ja | 1 bis 60 Zeichen | Anzeigename |

## Paketaufbau (Installer)

Ab Cockpit 2.8 kann der Installer ein deklaratives Modul aus einem **öffentlichen Repo auf github.com** holen. Angegeben
wird `https://github.com/<besitzer>/<repo>` (oder `git+https://github.com/<besitzer>/<repo>.git`) und eine Version; ohne
Port, Zugangsdaten, Abfrage, Fragment oder Unterpfad. Die Version ist der Tag `v<version>`. Als eigen gelten Repos von
`Stefan39`, alle anderen als fremd. Repos der [privaten Quelle](#private-quelle) sind nie fremd.

**Neue Versionen** findet der Installer an den Tags des Repos, aus dem das installierte Paket kam (Cockpit 2.10, COPI-261): Es zählt
nur `v<version>` mit einer SemVer-Version wie im Manifest (höchstens 100 Zeichen), die echt neuer ist als die installierte;
`v1`, `vorlage-1` oder eine Build-Angabe (`+…`) zählen nicht. Vorabversionen (`v2.0.0-rc.1`) zählen nur, wenn selbst eine
Vorabversion installiert ist. Gemeldet wird `kern.modul-update`; installiert wird nichts von selbst.

### Private Quelle

Ab Cockpit 2.13 kommt ein Modul auch von **einem** Server mit Forgejo 16, mit Lizenzschlüssel. Ihn nennt der Server der Instanz:

| Umgebungswert | Wer ihn bekommt | Form |
| --- | --- | --- |
| `COCKPIT_PRIVATE_QUELLE` | `cockpit` und `cockpit-installer` | `https://<server>`, ohne Pfad, Port und Zugangsdaten, nicht `github.com` |
| `COCKPIT_LIZENZSCHLUESSEL` | nur `cockpit-installer` | `<kunde>:<zugang>` |

Der Installer nimmt beide Werte oder keinen, sonst startet er nicht. Die Adresse eines Moduls ist dann
`https://module.example.com/<besitzer>/<repo>` (auch mit `git+` und `.git`), mit denselben Grenzen wie bei GitHub, und `quelle` im
Manifest nennt sie. Tag, Commit, Archiv, Prüfsumme und Paketaufbau gelten wie bei GitHub; die Herkunft ist
`module.example.com/<besitzer>/<repo>@<commit>`.

- **Jedes Paket braucht eine gültige [Signatur](#signatur) des Herausgebers, auch ohne `code`.**
- An den Server geht nur `<zugang>`, nur im Kopf `Authorization` und nur an genau diesen Host über `https`. Eine Weiterleitung auf
  einen anderen Host, Port oder ein anderes Protokoll lehnt der Installer ab. An GitHub geht nie ein Zugang.
- Der Schlüssel steht in keiner Meldung, keinem Log, keiner Adresse und nicht in der Datenbank. Das Cockpit braucht ihn nicht: Steht er trotzdem in seiner Umgebung, entfernt es ihn
  beim Start aus `process.env` und warnt ohne den Wert. Das ist nur ein Notbehelf: `/proc/<pid>/environ` bleibt unverändert, und
  Modulcode mit derselben UID kann den Wert dort weiter lesen. Der Schlüssel gehört deshalb gar nicht erst in die Umgebung des Cockpits.
- Fehlt das Recht, das Repo oder die Version, lautet der Grund immer: „Das Modul ist mit diesem Lizenzschlüssel nicht
  erreichbar. Prüfen Sie Schlüssel, Quelle und Version.“
- Forgejo braucht einen Zugang mit dem Recht `read:repository`, begrenzt auf die Repos des Kunden und sein Lizenz-Repo.

#### Lizenzdatei

Was gekauft oder gemietet ist, steht in `lizenz.yaml` im Repo `lizenzen/<kunde>` auf demselben Server; `<kunde>` ist der Teil des
Schlüssels vor dem Doppelpunkt.

```yaml
module:
  pipeline: { art: kauf }
  crm: { art: miete }                    # läuft
  funnel: { art: miete, bis: 2027-03-31 } # gekündigt, letzter bezahlter Tag
```

Die Datei wird streng geprüft: nur `module`, je Modul-Kennung `art` (`kauf` oder `miete`) und bei Miete wahlweise `bis`
(`JJJJ-MM-TT`), höchstens 64 KiB. `bis` bei `kauf` ist ein Fehler. Sie ist nicht signiert.

- Nur der Installer liest sie: beim Start, alle 6 Stunden und auf „Jetzt prüfen“, auch wenn er wegen einer neueren Datenbank sonst
  ruht.
- Prüfen und Installieren eines Pakets aus der privaten Quelle verlangen einen Eintrag, sonst: „Für dieses Modul steht keine Lizenz
  in Ihrer Lizenzdatei.“ Ein ruhendes Modul bekommt kein Update.
- Eine Störung (401, 403, 404, Netzfehler, kaputte Datei) oder ein nicht mehr genanntes Modul ist nie ein Lizenzende: Der letzte
  Stand bleibt, nur sein Zeitpunkt rückt nicht vor. Die Störung steht unter Verwaltung → Module.

**Wann ein Modul ruht.** Nur ein Modul zur Miete: ab dem 15. Tag nach `bis`, oder wenn die Datei 60 Tage lang nicht gelesen wurde
(ohne Eintrag zählt die Installation). Kalendertage nach Europe/Berlin; treffen beide Gründe zu, gilt der frühere. Gekaufte Module,
Module von GitHub und Bestandsmodule ruhen nie.

| Ruht | Bleibt |
| --- | --- |
| Seiten und Formulare des Modulcodes (`/module/<kennung>/seiten/…`) | Liste, Detail, Anhänge, Menü, Rechte |
| Übernehmen, Zurückgeben, Freigeben, Entscheiden, Beauftragen aus dem Modul, Erfassen, Verwerfen | Agenten-API: die Agenten liefern und lesen weiter |
| Widgets des Moduls, Aufgaben in den Nachrichten | die Daten, unverändert |

Geprüft wird bei jeder Anfrage nach Sitzung und Sichtbarkeit und vor dem Recht; eine Verlängerung wirkt ohne Neustart. Eigene
Prüfungen dafür braucht ein Modul nicht.
Ein laufendes Modul kann ein ruhendes weiter beauftragen; gesperrt ist nur, was vom ruhenden selbst ausgeht.

**Nach einer Störung.** Liegt der letzte gelungene Abruf länger als 6 Stunden zurück, versucht es der Installer alle 5 Minuten, nach
einer Stunde stündlich. Lag er beim Start des Cockpits länger als 7 Stunden zurück (etwa nach dem Zurückspielen einer Sicherung),
ruht in der ersten Stunde nichts; nur ein gelungener Abruf oder der Ablauf der Stunde beendet das. Bekannte Grenze: Jeder Neustart
des Cockpits gibt wieder diese Stunde.

```text
cockpit-modul.yaml                 Manifest, im Wurzelverzeichnis
sql/<schema>/0001_name.sql         Migrationen (oder im Ordner aus `migrationen`)
sql/<schema>/0002_name.sql
sql/views/v_modul_name.sql         je View eine Datei, Dateiname = View-Name
sql/rechte.sql                     optional
```

Der Installer nimmt ein Paket nur an, wenn alles davon zutrifft:

- `version` im Manifest gleicht dem Tag, `kern` passt zum laufenden Cockpit, `quelle` ist da und nennt dasselbe Repo.
- `ansicht` mit `fach` ist da: ein installiertes Modul hat ein eigenes Schema, außer es kommt [ohne ansicht](#module-ohne-ansicht);
  dann entfallen die Punkte zu Schema, Migrationen und Views. `fach.schema` hat höchstens 41 Zeichen
  (`^[a-z][a-z0-9_]{0,40}$`), ist weder `cockpit`, `public`, `information_schema` noch `pg_*` und gehört keinem anderen
  Modul.
- Die Migrationen heißen `NNNN_name.sql` (vier Ziffern, Kleinbuchstaben, Ziffern, `_`), liegen direkt in ihrem Ordner und
  sind ab `0001` ohne Lücke und Dopplung nummeriert. Der Ordner ist nicht das Wurzelverzeichnis und enthält sonst nichts, auch
  kein README, keine Unterordner und keine Datei auf `.SQL` (heißt er `sql`, dürfen darin `rechte.sql` und `views/` liegen). `fach.mindestens` ist nicht höher als die letzte Nummer.
- Direkt in `sql/` liegt nur `rechte.sql`, genau so geschrieben, dazu die Migrationen, falls ihr Ordner `sql` heißt. Jede andere
  Datei dort lehnt der Installer ab, auch `Rechte.sql` oder ein README.
- Jede View, die das Manifest nennt (`ansicht.view`, `ansicht.hinweise`, `ansicht.anhaenge`, `ansicht.uebersicht.verlauf`,
  `widgets[].quelle.view`), hat ihre Datei unter `sql/views/`; dort liegt keine weitere Datei.
- Manifest und `.sql`-Dateien sind gültiges UTF-8, das Manifest höchstens 256 KB groß.
- Das Repo enthält nur Dateien und Ordner, keine symbolischen Links. Grenzen: Archiv 5 MB, entpackt 20 MB, 1000 Dateien,
  30 Sekunden für das Holen.

Alles, was im Repo liegt (auch README, Bilder und Tests), zählt gegen die Grenzen und geht in die Prüfsumme des Inhalts
ein: SHA-256 über die nach Pfad sortierten Paare aus Pfad und SHA-256 des Inhalts.

### Wie der Installer das SQL ausführt

Das SQL eines Pakets läuft nie mit der Rolle des Cockpits, sondern angemeldet als `<schema>_modul`. Diese Rolle besitzt das
Schema und darf sonst nichts. Für die Dateien heißt das:

- **Der Name des Schemas** darf keiner Datenbankrolle gehören und nicht auf `_modul`, `_agent` oder `_code` enden:
  PostgreSQL sucht Funktionen und Tabellen ohne Schemaangabe zuerst im Schema, das wie die angemeldete Rolle heißt.
- **Das Schema gibt es schon**, wenn `0001` läuft. `CREATE SCHEMA` darf die Rolle nicht, auch nicht mit `IF NOT EXISTS`.
- **Rechte an die Rolle `cockpit` sind überflüssig:** Das Cockpit liest nur die Views, über seine Leserolle, und die Rechte
  dafür vergibt der Installer.
- **Migrationen** haben je ihre eigene Transaktion (`BEGIN` … `COMMIT`) und buchen sich selbst, genau mit ihrer Nummer:
  `<schema>._migration` mit den Spalten `version` und `herkunft`, die Herkunft aus `current_setting('fach.herkunft', true)`.
  `0001` legt die Tabelle an. Bucht sich eine Datei nicht oder eine weitere Nummer dazu, scheitert der Lauf. Was gebucht
  ist, läuft nicht noch einmal. Migrationen müssen zur bisherigen Version passen: deren Views bestehen noch, wenn sie laufen.
- **`sql/rechte.sql`** läuft bei jeder Installation und muss wiederholbar sein. Hier stehen die Rechte für `<schema>_agent`
  (auch `USAGE` auf dem Schema) und bei einem Modul mit `code` die für `<schema>_code`
  ([Datenbankrolle für den Code](#datenbankrolle-für-den-code)). Eine offene Transaktion am Ende ist ein Fehler.
- **View-Dateien** legen `<schema>.<view>` an, mit vollem Namen. Alle laufen in einer Transaktion des Installers, die sie nicht
  beenden dürfen. Zuvor entfernt der Installer alle Views im Schema, die mit `v_modul_` beginnen, auch solche aus einer
  Migration; eigene Hilfs-Views brauchen deshalb einen anderen Namen und bauen nicht auf `v_modul_*` auf. Angelegt wird in der
  Reihenfolge der Namen; baut eine View auf einer anderen auf, muss sie also im Alphabet dahinter stehen.
- **Aufschiebbare Trigger** (`CREATE CONSTRAINT TRIGGER … DEFERRABLE`) sind nicht erlaubt: Sie liefen erst nach der Prüfung.
  Aufschiebbare Fremdschlüssel und eindeutige Schlüssel sind es.
- Danach darf die Leserolle genau die genannten Views lesen. Rechte für sie oder für `PUBLIC` an allen anderen Tabellen,
  Views und Folgen im Schema nimmt der Installer zurück, ebenso `CREATE` am Schema und ein eigenes Recht der Leserolle an
  Funktionen. Nach dem
  Abschluss prüft er Views und Rechte noch einmal.
- Eine Anweisung läuft höchstens 5 Minuten und wartet höchstens 15 Sekunden auf eine Sperre, eine Datei läuft höchstens 10
  Minuten. Auf einer Verbindung darf die Datenbank höchstens 8 MB zurückschicken; große `SELECT`-Ausgaben gehören in keine Datei.

### Entscheidungen und Aufträge im eigenen Schema

Die SQL-Dateien und Views eines Pakets können **nichts im Schema `cockpit` lesen**, auch nicht `cockpit.entscheidung` und
`cockpit.auftrag`: Eine solche View scheitert schon beim Installieren. Was Menschen im Cockpit entscheiden und beauftragen, holt der
Agent des Moduls über die [Agenten-API](agenten-api.md#entscheidungen-get-internvorgaengeentscheidungen-copi-91) und schreibt es als
`<schema>_agent` in das eigene Schema. Die View liest dann nur dort. Beispiel für ein Modul `lager` (Ausschnitte):

```sql
-- sql/lager/0002_rueckmeldung.sql
ALTER TABLE lager.vorschlag ADD COLUMN entscheidung text, ADD COLUMN entschieden_am timestamptz,
  ADD COLUMN ticket text, ADD COLUMN ticket_url text;

-- sql/rechte.sql
GRANT USAGE ON SCHEMA lager TO lager_agent;
GRANT SELECT, UPDATE (entscheidung, entschieden_am, ticket, ticket_url) ON lager.vorschlag TO lager_agent;

-- sql/views/v_modul_lager.sql
CREATE VIEW lager.v_modul_lager AS
SELECT v.id, v.titel, CASE WHEN v.entscheidung IS NULL THEN 'gelb' ELSE 'gruen' END AS status, v.aktualisiert_am, v.ticket, v.ticket_url
  FROM lager.vorschlag v;
```

Der Agent fragt regelmäßig ab und übernimmt:

| Abfrage | Schreiben |
| --- | --- |
| `GET /intern/vorgaenge/entscheidungen?modul=lager` | je Eintrag `UPDATE lager.vorschlag SET entscheidung = <wert>, entschieden_am = <am> WHERE id = <id>`; zurückgenommene siehe unten |
| `GET /intern/vorgaenge/auftraege?von=lager` | je Eintrag `UPDATE lager.vorschlag SET ticket = <schluessel>, ticket_url = <url> WHERE id = <vorgang_id>` |

**Zurückgenommene Entscheidungen** nennt die API nicht, sie fehlen nur in der Liste. Die Liste endet aber bei den 500 jüngsten
geltenden Entscheidungen. Setzen Sie eine übernommene, die fehlt, deshalb nur so zurück (`entscheidung = NULL`, `entschieden_am = NULL`):

- **Weniger als 500 Einträge:** Die Liste ist vollständig. Jede übernommene, die fehlt, ist zurückgenommen.
- **Genau 500 Einträge:** Nur, wenn das gespeicherte `entschieden_am` mehr als eine Minute jünger ist als `am` des letzten Eintrags.
  Alle älteren bleiben, wie sie sind: Sie können fehlen, weil die Liste voll ist.
- Nur nach einer Antwort mit `200`. Ein Fehler ist keine leere Liste.

Eine Grenze bleibt: Ab 500 geltenden Entscheidungen erfährt der Agent von der Rücknahme einer **älteren** nichts, denn einzelne
Vorgänge lassen sich nicht abfragen. Dasselbe gilt, wenn durch das Zurücknehmen eine ältere Entscheidung wieder gilt, die nicht mehr
in der Liste steht: Der Agent sieht dann nur, dass die jüngere fehlt. Das Cockpit selbst zeigt auf der Detailseite immer den
richtigen Stand; die Zeile im Schema des Moduls gleichen Sie in diesem Fall von Hand an.

Bis der Agent das getan hat, zeigt die Detailseite Entscheidung und Auftrag trotzdem schon, denn die liest das Cockpit selbst. Mit
`entscheidung.aufgabe` verschwindet eine entschiedene Zeile sofort aus „Freigaben“, solange `aktualisiert_am` nicht jünger ist als die
Entscheidung. Setzen Sie `aktualisiert_am` deshalb beim Übernehmen nicht neu, sondern nur, wenn wieder ein Mensch gebraucht wird.

Ein Paket ersetzt ein vorhandenes Modul derselben Kennung nur, wenn dessen Manifest dieselbe `quelle` nennt und das Schema
gleich bleibt. Ältere Versionen lehnt der Installer ab, ebenso dieselbe Version mit anderem Inhalt. Ist das vorhandene
Modul von Hand eingespielt, zählt die Version in dessen Manifest, und dieselbe Version darf es übernehmen. Dieselbe Version mit
demselben Inhalt führt `sql/rechte.sql` und die View-Dateien noch einmal aus, aber keine Migration.

## Module mit Code

Ein Modul kann mit `code` eigenen Code mitbringen. Installieren kann es nur der Installer, und nur auf einer Instanz mit
[Volume für Module mit Code](handbuch/betreuer/ersteinrichtung.md#volume-für-module-mit-code); sonst lehnt er es schon bei der Prüfung
mit „Diese Instanz ist für Module mit Code nicht eingerichtet.“ ab. `modul-einspielen` nimmt ein Manifest mit `code` nicht an. Was der
Code zur Laufzeit darf (Seiten, Kern-API) und wie Installation und Rücknahme ablaufen, steht unter [Modulcode](modul-code.md).

```yaml
code:
  api: 1
  einstieg: code/index.mjs
  ansichten: code/ansichten
  stil: code/stil.css
```

| Feld | Pflicht | Regel | Bedeutung |
| --- | --- | --- | --- |
| `api` | ja | genau `1` | Fassung der Kern-API; eine andere wird mit „Diese Fassung der Kern-API kennt das Cockpit nicht.“ abgelehnt |
| `einstieg` | ja | relativer Pfad wie bei `migrationen`, endet auf `.mjs` | Das Modul, das geladen wird |
| `ansichten` | nein | relativer Pfad | Ordner mit den Vorlagen |
| `stil` | nein | relativer Pfad, endet auf `.css` | Stylesheet |
| `rollen` | ohne `ansicht` ja, mit `ansicht` verboten | Liste wie `rollen` der `ansicht` | Wer Seiten und Menü sieht (ab Cockpit 2.13) |
| `liest` | nein | Liste, derzeit nur `pipeline` | [Lesefunktionen des Kerns](modul-code.md#lesefunktionen-der-pipeline) für den Code; die Prüfseite nennt sie (ab Cockpit 2.13) |

Die Pfade stehen so da, wie die Datei im Paket heißt: ohne `./`, ohne doppelte und ohne abschließende Schrägstriche. Jede genannte
Datei liegt im Paket, der Ordner enthält mindestens eine.

### Module ohne `ansicht`

Ab Cockpit 2.13 darf ein Modul mit `code` ohne `ansicht` kommen, wenn es keine eigenen Daten und keine deklarierte Seite
braucht:

```yaml
code:
  api: 1
  einstieg: code/index.mjs
  rollen: [betriebs_admin]
```

- **Kein Datenbankschema.** Es gibt weder Schema noch Rollen, Passwort oder Zugang in `zugaenge.json`, und dem Code fehlt `db`
  ([Kern-API](modul-code.md#kern-api)).
- **Nicht möglich** sind `migrationen`, `widgets` (jedes liest eine View) und Agenten mit `datenbank: true`; im Paket liegt keine
  Datei unter `sql/`. Ein Verstoß wird mit dem Feld oder der Datei abgelehnt.
- **Sichtbarkeit:** `code.rollen` gilt wie sonst `rollen` der `ansicht`. Ein Fachmodul braucht eine Kundenrolle, der Betreuer sieht
  es erst nach der Freigabe; ein Modul mit `art: betrieb` sieht er immer.
- `/module/<kennung>` leitet auf `/module/<kennung>/seiten` weiter. Detailseiten und Eingriffe gibt es nicht.
- **Eine Route `GET /` ist Pflicht;** ohne sie lädt der Code nicht. Ist der Code nicht geladen, sagt die Seite das allen, die das
  Modul sehen (`503`).
- **Kein Wechsel:** Ein Update kann eine `ansicht` weder hinzufügen noch entfernen; dafür braucht das Modul eine neue Kennung.
- Installieren kann es nur der Installer; `modul-einspielen` nimmt es nicht an.
- **Kein Rückweg auf 2.12.0 allein über das Image:** Ist ein solches Modul installiert, fallen dort alle Modulseiten aus. Vor der
  ersten Installation eines solchen Moduls die Datenbank [sichern](handbuch/betreuer/sicherung.md). Code aus der privaten Quelle lädt
  2.12.0 außerdem nicht, deklarierte Seiten bleiben ([Rückweg](installation.md#9-rückweg)).

### Datenbankrolle für den Code

Der Code eines Moduls arbeitet mit einer eigenen Datenbankrolle `<schema>_code`. Ein Modul ohne `code` oder ohne `ansicht` bekommt
keine.

- Der Installer legt die Rolle ohne Anmeldung an. Ein Passwort bekommt sie, wenn der Code zum ersten Mal eingerichtet wird; es
  bleibt bei Updates gültig. Hat eine neue Version keinen `code` mehr, sperrt er die Rolle.
- **Rechte vergibt das Modul selbst** in `sql/rechte.sql`, wie für `<schema>_agent`; der Installer vergibt keine an Tabellen:

  ```sql
  GRANT USAGE ON SCHEMA lager TO lager_code;
  GRANT SELECT, INSERT, UPDATE ON lager.vorschlag TO lager_code;
  ```

- Nach `sql/rechte.sql` und am Ende der Installation prüft der Installer, was die Rolle darf, auch über `PUBLIC`. Sie darf keine
  besonderen Rechte haben, keiner Rolle angehören (auch nicht `<schema>_modul`), nichts besitzen, nirgends anlegen (auch nicht im
  eigenen Schema) und an keine Tabelle, View oder Folge außerhalb ihres Schemas kommen, also weder an `cockpit` noch an andere
  Module. Temporäre Tabellen zählen nicht. Sonst scheitert die Installation.
- **Ausnahme Funktionen:** Funktionen anderer Schemata prüft der Installer nicht. Eine `SECURITY DEFINER`-Funktion eines anderen
  Moduls erreicht die Rolle aber nur, wenn dieses `USAGE` auf seinem Schema vergibt.
- **`GRANT ALL` auf Tabellen wird abgelehnt**, denn es enthält `TRIGGER`, und damit liefe Code der Rolle mit den Rechten dessen,
  der in die Tabelle schreibt, auch als `<schema>_modul`. Nennen Sie die Rechte einzeln: `SELECT`, `INSERT`, `UPDATE`, `DELETE`
  (auch mit `ON ALL TABLES IN SCHEMA`), für Folgen `USAGE`.
- Vor jeder Installation nimmt der Installer `<schema>_code` `CREATE` am Schema und `TRIGGER` auf dessen Tabellen weg, damit ein
  gescheitertes Update die bisherige Version nicht aufhält. Alle anderen Rechte bleiben.

### Wer Code mitbringen darf

Modulcode läuft ohne Sandbox im Prozess des Cockpits und könnte dessen Umgebung, Datenbankzugang und die Zugänge anderer Module lesen.
Wer hier zugelassen ist, dem vertrauen Sie also ganz.

- **Eigene Repos** (`Stefan39`): nur mit gültiger Signatur des Herausgebers. Sein öffentlicher Schlüssel steht in
  `src/module/code/signatur.ts`. Hat die installierte Version `code`, braucht auch ein Update ohne `code` diese Signatur, sonst lehnt der
  Installer es bei der Prüfung und noch einmal bei der Installation ab. Alle anderen Pakete von GitHub ohne `code` brauchen keine.
- **[Private Quelle](#private-quelle)**: jedes Paket nur mit gültiger Signatur, auch ohne `code`. `COCKPIT_FREMDER_CODE` gilt dort
  nicht.
- **Fremde Repos**: nur, wenn der Server sie erlaubt: `COCKPIT_FREMDER_CODE=besitzer/repo,besitzer/anderes` in der Umgebung von
  `cockpit-installer` und `cockpit`. Groß- und Kleinschreibung ist gleich; in jeder anderen Form starten beide nicht. Eine
  Signatur braucht es dort nicht. Liegt aber eine `cockpit-modul.sig` im Paket, die nicht vom Herausgeber des Cockpits stammt,
  wird das Paket abgelehnt. Der Eintrag vertraut einem Namen, nicht einer Person: Streichen Sie ihn, wenn das Repo umgezogen ist oder den
  Besitzer gewechselt hat, denn den frei gewordenen Namen könnte jemand anderes übernehmen.

### Signatur

`cockpit-modul.sig` im Wurzelverzeichnis ist eine Ed25519-Signatur (base64) über den Text
`cockpit-modul\n<kennung>\n<version>\n<summe>` (ohne Zeilenende). `<summe>` ist die Prüfsumme des Inhalts wie unter
[Paketaufbau](#paketaufbau-installer), aber ohne die Datei `cockpit-modul.sig`.

Auch ein Manifest ohne `code` lässt sich so unterschreiben: nötig für das Update, mit dem ein eigenes Modul seinen Code aufgibt.

Erzeugt wird sie auf dem Rechner des Herausgebers, in einem Checkout des Cockpits (braucht `git`, keine Datenbank; geben Sie
absolute Pfade an):

```bash
npm run cli -- modul-signieren schluessel /pfad/herausgeber.pem
npm run cli -- modul-signieren /pfad/modul-repo --schluessel /pfad/herausgeber.pem
```

Der erste Befehl legt einmalig `herausgeber.pem` (privat, mit Passphrase, AES-256, nur für Sie lesbar) und
`herausgeber.pem.pub` (öffentlich) an und überschreibt nichts. Der private Schlüssel gehört in kein Repo. Der zweite
unterschreibt den Stand von `HEAD` und läuft nur in der Wurzel eines Repos ohne uncommittete Änderungen. Danach:
`cockpit-modul.sig` committen und erst dann den Tag `v<version>` setzen. Jede spätere Änderung macht die Signatur ungültig.

**Grenzen.** Unterschrieben wird, was `git archive` auf Ihrem Rechner liefert; es muss Byte für Byte dem Archiv von GitHub
gleichen (bei der privaten Quelle dem von Forgejo). Globale Attributdateien (`core.attributesFile`, die des Systems) beachtet der Befehl deshalb nicht. Er lehnt ab,
wenn `.git/info/attributes` Einträge hat oder eine committete `.gitattributes` `export-subst` oder `filter=` (auch Git LFS)
nutzt. Alles andere, etwa eine Git-Version, die ein Attribut anders auslegt als GitHub, sieht er nicht: Dann ist die
Signatur trotz Erfolgsmeldung beim Prüfen ungültig.

## Der Kern als Manifest

Der Kern beschreibt seinen Beitrag selbst im gleichen Vokabular (`src/module/manifest/kern.ts`). Er geht nie durch die
Prüfung eines Modul-Manifests: er darf Ereignisse der Schwere `sicherheit` melden und braucht keine View als Quelle.

| Art | Kennungen |
| --- | --- |
| Gruppe | `betrieb` („Betrieb") |
| Menü | `agenten` (`/agenten`), `zeitplan` (`/zeitplan`), `freigaben` (`/freigaben`; Recht `technik_sehen`, nur mit konfigurierter Repo-Wache) |
| Ereignisse | `anmeldung-neu`, `betreuer-neu`, `faktor-geaendert`, `admin-vertretung`, `agent-token-neu` (alle `sicherheit`); `update-verfuegbar` (`info`); `modul-update` (`achtung`, Recht `module_installieren`); `modul-code-gestoert` (`stoerung`, Recht `module_installieren`); `modul-miete` (`achtung`, Recht `module_installieren`); `freigabe-offen` (`achtung`) |

Die Menüeinträge des Kerns tragen den Schlüssel `kern.<kennung>`, laufen nicht durch die Pfadprüfung der Module und stehen in der
Navigation vor denen der Module. Die Instanz kann Gruppen umbenennen, ordnen und Module umsortieren (Verwaltung → Navigation).

Widgets des Kerns (Schlüssel `kern.<kennung>`); ein Widget mit Recht erscheint nur Zugängen, die es halten:

| Widget | Recht |
| --- | --- |
| `freigaben-offen` | `technik_sehen` |
| `meldungen-letzte` | keines |
| `ki-verbrauch` | `technik_sehen` |
| `agenten-status` | keines |
| `server-zustand` | `technik_sehen` |

## Bestandsblöcke

Jeder `cockpit:`-Block, der heute eingespielt ist, lässt sich als Manifest lesen, ohne dass er angefasst wird
(`src/module/manifest/aus-block.ts`). Die Abbildung ist fest:

| Manifest-Feld | Wert aus dem Block |
| --- | --- |
| `manifest` | `1` |
| `kennung` | `kennung` des Blocks |
| `name` | `menuename` |
| `version` | `0.0.0` (der Block kennt keine) |
| `lizenz`, `herausgeber` | `unbekannt` |
| `kern` | `>=1.0.0` |
| `art` | `art` des Blocks, sonst `fach` |
| `gruppe` | bei `art: betrieb` die Gruppe `betrieb` („Betrieb"), sonst `module` („Module") |
| `menue` | ein Eintrag `start` mit `menuename` als Text, Pfad `/module/<kennung>`, `badge` genau dann, wenn der Block einen `posteingang` hat |
| `widgets` | leer; mit `uebersicht` im Block ein Widget `uebersicht` (Titel `menuename`, Größen `1x1` bis `2x1`, Quelle die View des Blocks) |
| `einstellungen`, `rechte` | leer |
| `agenten` | ohne `agent` im Block leer; sonst ein Agent mit der Kennung aus dem Block, dem Namen auf 40 Zeichen gekürzt und dem Zweck „aus dem Bestandsblock" |
| `ereignisse` | leer; mit `posteingang` im Block das Ereignis `neu` („Neuer Eintrag", `info`) |
| `ansicht` | der Block, unverändert |

Kein Bestandsmodul muss deshalb umgestellt werden.

## Einspielen

`modul-einspielen` liest von der Standardeingabe und erkennt ein Manifest am obersten Schlüssel `manifest: 1`; ohne ihn
gilt die Eingabe wie bisher als Block; trägt sie einen obersten Schlüssel `manifest` mit einem anderen Wert als `1`,
lautet die Meldung „Manifest-Format <wert> kennt dieser Kern nicht.“ Beim Manifest prüft der Befehl das Schema und hält `kern` gegen die Version des
laufenden Cockpits (`COCKPIT_VERSION`, sonst `package.json`); passt sie nicht, lautet die Meldung „Das Modul <kennung>
braucht Cockpit <bereich>, installiert ist <version>." Der Block unter `ansicht` wird wie ein einzeln eingespielter Block
gespeichert und geprüft, das geprüfte Manifest steht zusätzlich in `cockpit.modul.manifest`. `module-auflisten` zeigt je
Modul die Spalte „Format": `Block` oder `Manifest <version>`. Einzelheiten stehen im [Modul-Vertrag](modul-vertrag.md),
Abschnitt „Manifest statt Block".

## Was in 1.9 noch nicht geht

- **`code`** lehnt 1.9 ab. Was heute damit geschieht, steht unter [Module mit Code](#module-mit-code); deklarative Module
  (Ansichten über SQL-Views) gehen ohne.
- **Module ohne `ansicht`** nimmt `modul-einspielen` nicht an; ab Cockpit 2.13 installiert sie der Installer, wenn sie
  [`code`](#module-ohne-ansicht) mitbringen.
- **Einstellungen und Rechte** werden mit dem Manifest geprüft und gespeichert, wirken aber erst ab Cockpit 2.0 (eigene
  Rollen, Einstellungsseite). Dasselbe gilt für Menüeinträge, Widgets, Agenten-Vorlagen und Ereignisse: 1.9 hält sie
  nur bereit, die Oberfläche dazu kam mit den 2.x-Versionen (seit 2.10 trägt man Einstellungen unter Verwaltung →
  Module → Einrichten ein und lädt dort die Agenten-Vorlagen herunter).
- **`migrationen`** und **`quelle`** werden in 1.9 geprüft und gespeichert, aber nicht ausgewertet: Fachmigrationen
  laufen weiter über den `fach`-Teil des Blocks (Handbuch „Fachmigrationen"), die Update-Prüfung über die Quelle kommt
  später (seit 2.x: Der Installer sucht nach neuen Versionen installierter Pakete, Handbuch „Updates“).
