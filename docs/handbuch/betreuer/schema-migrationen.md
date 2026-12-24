# Schema und Migrationen

[Zurück zum Handbuch](../README.md)

## Schema und Migrationen (Epic E1)

Auf einer neuen Kundeninstanz entsteht das Schema `cockpit`, und bei einem Image-Update wird es
nachgezogen, **ohne dass jemand von Hand SQL ausführt**. Der Weg ist ein Befehl des Server-Kommandos
(COPI-31):

```bash
# Neue Instanz: einmal vor dem ersten Start. Update: nach jedem Wechsel des Images.
# Nur mit Installer, vor dem Wechsel: anhalten, damit keine Installation in das Update läuft.
docker compose stop cockpit-installer
docker compose run --rm cockpit node dist/cli/index.js migrieren
docker compose up -d cockpit
# Nur mit Installer, nach jedem Wechsel des Images: er braucht dasselbe wie das Cockpit.
docker compose pull cockpit-installer && docker compose up -d cockpit-installer
```

`run --rm`, nicht `exec`: das Cockpit **startet ohne Schema nicht**, und in einem beendeten Container
lässt sich nichts ausführen. `run` startet einen einmaligen Container mit derselben Umgebung
(`DATABASE_URL` …) und räumt ihn danach weg. Ist die Datenbank auf dem Stand, tut `migrieren` nichts
(„Das Schema ist auf dem Stand: nichts zu tun.") — der Befehl ist beliebig oft wiederholbar.

| Aufruf | Wirkung |
| --- | --- |
| `migrieren` | wendet alle ausstehenden Migrationen an, in der Reihenfolge ihrer Nummern |
| `migrieren --status` | zeigt je Migration `angewendet`, `ausstehend` oder `unbekannt`, ändert nichts |
| `migrieren --zurueck --bestaetigt` | nimmt **nur die letzte** Migration zurück (siehe „Rückwärts") |

**Was das Image dafür enthält.** Der Runner (`src/datenbank/migrationen.ts`, im Build als
`dist/datenbank`) und die Migrationen (`db/migrations`, im Image `/app/db/migrations`). Bis COPI-31
fehlte beides; auf einer leeren Datenbank brach der Container mit `relation "cockpit.user" does not
exist` ab, und die Doku nannte keinen Weg. Es gibt **eine** Implementierung: `npm run migrate`
(Entwicklung, Testdatenbank, CI) ruft dieselbe Bibliothek.

**Die Start-Prüfung.** Als Erstes, vor jeder anderen Abfrage, vergleicht das Cockpit die Datenbank mit
den Migrationen des Images. Fehlt das Schema oder eine Migration, endet es mit **Exit-Code 3** und sagt,
was fehlt und was zu tun ist — statt mit einem SQL-Fehler:

```
COCKPIT STARTET NICHT
Das Schema cockpit fehlt in der Datenbank. Migration 0001_init ausstehend (und 15 weitere).
Bitte ausführen: docker compose run --rm cockpit node dist/cli/index.js migrieren
```

Mit `restart: unless-stopped` (Compose-Fragment) startet der Container in diesem Zustand immer wieder
neu und wiederholt die Meldung, bis migriert ist: das ist gewollt, es macht den fehlenden Schritt
sichtbar. Ist die Datenbank **neuer als das Image** (angewendete Migration, die das Image nicht kennt),
startet das Cockpit mit einer Warnung im Log: ein Rückbau auf ein älteres Image soll nicht am Schema
scheitern, additive Migrationen tragen das.

**Warum nicht automatisch beim Start?** Ein Image-Update würde die Datenbank sonst ohne Freigabe
verändern. Das widerspricht „Updates sind Anträge" (ADR 13.1): die Freigabe liegt außerhalb, die
Ausführung beim Werkzeug `cockpit-update` bzw. beim Betreuer, und der Schritt `migrieren` ist dabei
sichtbar und protokollierbar. Auch ein getrennter Init-Container wurde verworfen: er brauchte einen
zweiten Dienst je Kunde („ein Prozess, ein Container").

**Regeln des Runners.**

- **Nur ein Lauf zugleich.** `LOCK TABLE cockpit.migration_sperre` in einer offenen Transaktion auf einer zweiten
  Verbindung umschließt jeden Lauf: rufen Betreuer und Admin-Agent gleichzeitig `migrieren` auf, wartet der zweite und
  findet danach ein fertiges Schema vor. Die leere Tabelle legt `migrieren` selbst an; außer dem Eigentümer hat keine Rolle
  ein Recht an ihr, eine Rolle eines Moduls kann Migrationen also nicht aufhalten. Stirbt die zweite Verbindung, bricht der
  Lauf ab, ohne die laufende Migration festzuschreiben.
- **Jede Migration in einer eigenen Transaktion**, samt dem Eintrag in `cockpit.schema_migrations`. Eine
  kaputte Migration hinterlässt nichts Halbes; die vorherigen bleiben angewendet, der Fehler nennt die
  Migration (`Migration 0007_… fehlgeschlagen: …`, Exit 1), und der nächste Aufruf setzt dort fort.
- **Nur gültige Paare.** Jede Migration braucht `NNNN_name.up.sql` und `NNNN_name.down.sql`, der Name
  in Kleinbuchstaben. Eine Migration ohne `down` wird abgewiesen: ohne `down` gäbe es keinen Rückweg.

### Rückwärts: wann, von wem, womit

`migrieren --zurueck --bestaetigt` nimmt **genau die letzte** Migration zurück, die das Image kennt
(mehrfach aufrufen für mehr). Es ist die Ausnahme, nicht der Weg, und deshalb bewusst unbequem:

- **Wann:** Nur wenn ein Update zurückgenommen werden muss **und** das Zurückgehen der Daten hinnehmbar ist.
  Die `.down.sql` **löschen Tabellen, Spalten und Daten** (etwa die Passkeys und Ersatzcodes bei `0012`,
  die offenen Wiederherstellungs-Links bei `0014`, bei `0001` das ganze Schema). Meist ist es besser, ein
  älteres Image auf der neueren Datenbank laufen zu lassen (siehe oben); die meisten Migrationen sind
  additiv.
- **Von wem:** Vom Betreuer am Server (später vom Admin-Agenten über `cockpit-update`, E3), **nie**
  automatisch und nie über die Oberfläche. Ohne `--bestaetigt` läuft der Befehl nicht (Exit 2), damit
  ihn kein Tippfehler auslöst.
- **Womit, in dieser Reihenfolge:** (1) Cockpit anhalten (`docker compose stop cockpit`), (2) eine
  [Sicherung der Datenbank](sicherung.md#sichern) ziehen, solange es die automatische Sicherung noch nicht gibt (E7), (3) `docker compose run --rm cockpit node dist/cli/index.js migrieren
  --zurueck --bestaetigt`, so oft wie nötig, (4) das **ältere** Image eintragen und starten. Ein Image, das
  weniger Migrationen kennt, startet auf der zurückgenommenen Datenbank; eines, das mehr kennt, verweigert
  den Start mit der Meldung oben.
- **Getestet:** `test/migrationen-datenbank.test.ts` geht die ganze Kette rückwärts durch alle Migrationen
  bis zur leeren Datenbank und wieder vorwärts. Dabei fiel auf, dass der alte Runner `0001` nie
  zurücknehmen konnte (die `down` entfernt das Verzeichnis, das er danach fortschreiben wollte); der
  neue trägt den Eintrag nur nach, wenn das Verzeichnis noch da ist.

Nicht Teil: automatisches Zurückrollen bei fehlgeschlagenem Update (E3, Update-Antrag) und die Sicherung
vor der Migration (E7, Betrieb & Rückbau).

**CI (Gate 6).** Der Docker-Job startet eine leere PostgreSQL und lässt `docker/smoke-schema.sh` den Weg
einer neuen Instanz nachspielen: Start ohne Schema (Exit 3 mit Meldung), `migrieren`, zweiter Aufruf tut
nichts, `--status` zeigt nichts Offenes, danach Start und Antwort auf `/gesund`. Das Skript läuft auch
lokal (Nutzung im Kopf der Datei).

### Tabellen des Zustandsbilds (Epic E3, COPI-34)

Migration `0015_zustandsbild` legt fünf Tabellen an. Sie sind der Vertrag zwischen dem Admin-Agenten (der
meldet) und dem Cockpit (das zeigt und beantragt): **das Cockpit prüft nichts selbst** (ADR 4). Die Regeln
stehen als Constraint oder Trigger **in der Datenbank**, nicht nur in einer Route, damit ein späterer Fehler
im Anwendungscode sie nicht aufweichen kann.

| Tabelle | Inhalt | Regeln der Datenbank |
| --- | --- | --- |
| `wache` | Herzschlag je Wache: Kennung, erwarteter Takt, letzter Lauf; dazu der Anzeigename (COPI-37, Migration `0017`) | `letzter_lauf` ist NULL, solange nie gemeldet wurde (kein erfundener Zeitpunkt); Takt > 0; Anzeigename NULL oder 1–60 Zeichen mit mindestens einem sichtbaren Zeichen |
| `befund` | eine Meldung einer Wache: Status `gruen`/`gelb`/`rot`, Text intern, Klartext für den Kunden | `kundensichtbar` ist per Default `false`; sichtbar wird ein Befund nur mit Klartext (`text_kunde`), denn der Kunde sieht nie den Rohbefund |
| `agent` | Inventar, das der Admin-Agent liefert: Rolle, Version, Grenzen, Zeitplan | je Agent eine Zeile (neues Inventar überschreibt); Grenzen sind ein Objekt, Zeitplan eine Liste |
| `instanz` | genau eine Zeile: Version und Digest des laufenden Cockpits | `id` ist immer `true` (keine zweite Zeile); Digest nur als vollständiger `sha256:`-Wert oder NULL |
| `eingriff` | der Update-Antrag („das Cockpit beantragt, es aktualisiert nichts", ADR 13.1) | siehe unten |

**`eingriff`.** Die Kette ist `beantragt → freigegeben → laeuft → erledigt | fehlgeschlagen`; **jede andere
Kante lehnt die Datenbank ab** (Trigger `eingriff_kette`), auch Rückwärts und Überspringen. `haengt` (länger
als 15 Minuten in `laeuft`) wird nie gespeichert, sondern beim Lesen abgeleitet. Nach dem Antrag stehen Art,
Ziel-Digest, Rückweg (`digest_vorher`), Antragsteller und Antragszeitpunkt fest: die Freigabe lautet auf
Vorgangs-ID und Ziel-Digest, änderte sich der Digest, wäre sie wertlos. Die Zeitstempel je Übergang setzt die
Datenbank; wer sie von Hand mitgibt, wird abgelehnt statt stillschweigend überschrieben. In E3 gibt es nur die
Art `cockpit-image`, `modul` folgt mit der Modul-Registry (E5). `digest_vorher` steht in derselben Zeile, der
Rückweg ist damit ein Befehl und keine Recherche.

Seit Migration `0018_update_antrag` (COPI-40) gibt es eine fünfte Kante `beantragt → zurueckgezogen`: ein Antrag,
der noch nicht freigegeben ist, lässt sich zurücknehmen; ein freigegebener nicht mehr. Und es gibt **höchstens einen
offenen Antrag** je Art (`beantragt`, `freigegeben`, `laeuft`; partieller Unique-Index `eingriff_ein_offener_antrag`),
auch mit anderem Ziel — für den Admin-Agenten stehen nie zwei Updates des Cockpits zugleich an.

Seit Migration `0020_eingriff_lebenszyklus` (COPI-41) trägt ein Eingriff ab der Freigabe eine **Ziel-Version**
(`ziel_version`, SemVer ohne Build-Metadaten wie `1.5.0`): der Admin-Agent nennt sie mit der Freigabe, danach steht sie
fest (`eingriff_ziel_version_passt`, `eingriff_ziel_version`). Und **`laeuft → erledigt` gilt nur mit Beleg**: wenn
`cockpit.instanz` genau diesen Ziel-Digest und diese Version (ohne den Commit) meldet (`eingriff_ohne_beleg`). Warum die
Version zählt: der Digest der Selbstmeldung kommt aus der Umgebung — bliebe beim Update die `image:`-Zeile stehen,
meldete das alte Image den neuen Digest; die gebackene Version verrät es.

Seit Migration `0040_modul_update` (COPI-106) gibt es die Art **`modul`**: statt der Digests `modul_kennung`,
`ziel_commit` (7–40 Hex) und `herkunft_vorher` (der Weg zurück), beide Formen schließen einander aus
(`eingriff_art_passt`). Dazu `fehler_grund` für beide Arten (nur mit `fehlgeschlagen`, danach fest). Der offene Antrag
ist seitdem **je Art und Modul** eindeutig. `laeuft → erledigt` gilt beim Modul nur, wenn die aktive Version des Moduls
aus dem Ziel-Commit stammt (Trigger `eingriff_modul`); der Beleg des Images (`eingriff_lebenszyklus`) gilt nur für seine
Art.

**Der Digest kommt nicht aus dem Image.** Ein Image kann seinen eigenen Digest nicht enthalten (er ist ein Hash
über den Inhalt). Er wird deshalb beim Deployment mitgegeben (`COCKPIT_IMAGE_DIGEST`); lokal bleibt er leer. Die
Selbstmeldung selbst steht unter „Einstellungen und Versionen". Getestet ist das Schema in `test/zustandsbild-schema-datenbank.test.ts` (Regeln der Tabellen, jede
erlaubte und jede verbotene Kante der Kette, Up und Down gegen eine leere Datenbank).
