# Updates und Versionen

[Zurück zum Handbuch](../README.md)

## Versionen (Epic E3, COPI-39)

Die Seite **Verwaltung → Updates** hat seit COPI-261 drei Reiter. Sie sehen nur die, für die Sie ein Recht haben; ein
Reiter ohne Recht fehlt in der Leiste und antwortet mit „Nicht erlaubt“.

| Reiter | Adresse | Was er zeigt | Wer |
| --- | --- | --- | --- |
| **System** | `/verwaltung/system/updates` | Cockpit mit Freigabemodus und Antrag, Installer | „Erscheinungsbild ändern“ oder „Update beantragen“ |
| **Module** | `/verwaltung/system/updates/module` | [Module](#der-reiter-module-copi-261) und Freigabemodus für Module | Pakete: „Module installieren“; Module ohne Paket und Freigabemodus: Betreuersicht |
| **Agenten** | `/verwaltung/system/updates/agenten` | gemeldete Agenten mit Version und die Agenten der Module mit ihrer letzten Meldung, nur Anzeige | Betreuersicht (`technik_sehen`) |

Oben steht „Ansicht: <Rolle>", darunter je Bereich eine Karte. Der Betreuer beantragt hier Updates (COPI-40, unten).

![Verwaltung → Updates, Reiter Module](../bilder/admin-updates-module-desktop.png)

**Installer.** Ist ein Installer eingerichtet, nennt der Reiter System seine letzte Meldung, der Betreuersicht auch seine
Version. Meldet er sich nicht, steht das dort; nannte seine letzte Meldung eine andere Version als die des Cockpits, warnt die
Seite auch davor: Beide Images brauchen dieselbe Version.

| Sicht | Wer | Was sie zeigt |
| --- | --- | --- |
| Kunde | Betriebs-Admin | ein Satz je Bereich: „Aktuell.", „Update angefragt." oder „Update fehlgeschlagen, Betreuer ist informiert." — **keine Digests, keine Versionsnummern** (ADR 13.1) |
| Betreuer | Recht `technik_sehen` | Marke „Nur Betreuer"; je Bereich Version, laufender Digest, gestartet, Soll-Digest, verfügbare Version, Stand der Versions-Wache, eine Plakette und der letzte Antrag |

| Angabe | Quelle |
| --- | --- |
| Version, laufender Digest, gestartet | die **Selbstmeldung** in `cockpit.instanz` (siehe unten) |
| Soll-Digest | das Ziel eines **offenen** Antrags (`beantragt`, `freigegeben`, `laeuft`) in `cockpit.eingriff`; sonst „kein Update beantragt" |
| Verfügbar | der Text des jüngsten Befunds der Wache `version-cockpit`, **unverändert** — das Cockpit wertet ihn nicht aus und fragt GHCR nie selbst (ADR 4) |
| Versions-Wache | „zuletzt geprüft vor …" dieser Wache; bleibt sie aus (Takt eine Woche), in Warnfarbe |
| Plakette | hängender Antrag (länger als 15 Minuten in `laeuft`, COPI-41): Rot „Update hängt", das geht allem vor; offener Antrag: „Update angefragt"; gescheiterter: „Update fehlgeschlagen"; sonst (auch nach einem zurückgezogenen) der Status der Wache: Grün „Aktuell", Gelb „Update verfügbar", Rot „Prüfung gestört" |
| Letzter Antrag | der jüngste Antrag, gleich in welchem Stand (COPI-41): Stand („wartet auf Freigabe", „freigegeben", „läuft", „hängt", „erledigt", „fehlgeschlagen", „zurückgezogen"), Ziel, Ziel-Version, **Weg zurück** (`digest_vorher`) und wann jede erreichte Stufe war — auch nach dem Abschluss, denn dann braucht man den Weg zurück |
| Satz der Kundensicht | nur der Status des jüngsten Antrags (ein zurückgezogener: „Aktuell.", ein hängender: „Update angefragt.") |

- **Die Trennung liegt in der Abfrage** (`src/status/versionen-speicher.ts`): die Kundensicht liest nur den Status des
  jüngsten Antrags. Die Kundenseite ist mit und ohne Selbstmeldung und Befund der Versions-Wache **byteidentisch**
  (getestet).
- **Versions-Wache:** je Bereich eine; für das Cockpit-Image `version-cockpit`. Wie der Agent sie meldet (Takt, Farben,
  Text unter „Verfügbar"), steht im Vertrag [`docs/agenten-api.md`](../../agenten-api.md#die-versions-wache).
- Digests werden gekürzt angezeigt, stehen aber vollständig im Dokument (markieren und kopieren liefert den ganzen
  Wert). Alles wird maskiert, nichts verlinkt; die Seite ist `no-store`.

### Update beantragen (COPI-40)

„Das Cockpit aktualisiert nichts. Es beantragt." (ADR 13.1) Nur wer das Recht `update_beantragen` hat — der
Betreuer —, sieht in der Karte „Cockpit" das Feld **Ziel-Digest** und den Knopf **Update beantragen**. Betriebs-Admin
und Mitarbeiter sehen weder Feld noch Knopf, und ein „Jetzt aktualisieren" gibt es für niemanden.

1. `POST /einstellungen/update` prüft die Eingabe und zeigt eine **Bestätigungsseite** mit beiden Digests vollständig
   (läuft jetzt / Ziel). Angelegt wird hier noch nichts — ein Schritt gegen Fehlklicks.
2. `POST /einstellungen/update/bestaetigen` (das Formular der Bestätigungsseite) schreibt **eine** Zeile
   `cockpit.eingriff` (`art: cockpit-image`, `ziel_digest`, `digest_vorher` = der laufende Digest, `beantragt_von` = das
   Konto, Status `beantragt`) und den Protokolleintrag `update_beantragt` — in einer Transaktion — und kehrt zum
   Reiter System zurück („Antrag gestellt. Die Freigabe erfolgt außerhalb des Cockpits.").
3. Solange der Antrag auf die Freigabe wartet, steht dort „Antrag Nr. … wartet auf die Freigabe." mit **Antrag
   zurückziehen** (`POST /einstellungen/update/zurueckziehen`, Status `zurueckgezogen`, Protokoll
   `update_zurueckgezogen`). Ist er freigegeben oder läuft, gibt es hier nichts mehr zu tun.

| Regel | Wie |
| --- | --- |
| nur der Betreuer | Recht `update_beantragen`, geprüft als `preHandler` vor jeder der drei Routen und noch einmal im Handler; sonst `403`, es entsteht nichts. Anonyme schickt das Tor vorher zur Anmeldung |
| Ziel-Digest streng | genau `sha256:` und 64 Zeichen `0–9a–f` (nur Leerraum an den Rändern fällt weg); kein Tag, keine Version, kein gekürzter Digest, keine Großbuchstaben, kein Bildname davor |
| kein Antrag ohne Rückweg | ohne laufenden Digest (Selbstmeldung ohne `COCKPIT_IMAGE_DIGEST`) bietet die Seite keinen Antrag an und die Route stellt keinen (`409`) |
| kein Leerlauf | ein Ziel, das schon läuft, wird abgewiesen |
| CSRF | **Herkunft Pflicht:** `Origin` oder `Referer` muss die eigene Adresse sein (`herkunftBelegt`) — strenger als bei der Anmeldung, denn unter `<kuerzel>.example.com` ist jede Nachbar-Subdomain für `SameSite` „same site". Dazu eine **signierte Bestätigung** (HMAC über Konto, Ziel, laufenden Digest, Ablauf; zehn Minuten; Schlüssel nur im Speicher des Prozesses) |
| kein Doppelantrag | höchstens ein offener Antrag, festgehalten in der Datenbank (Migration `0018`): auch ein doppelt oder gleichzeitig abgeschicktes Formular ergibt genau eine Zeile (`409` für die übrigen) |
| Fehler beim Schreiben | Transaktion zurückgenommen, nach außen ein fester Satz (`500`), keine Meldung der Datenbank |

**Die Freigabe geschieht außerhalb des Cockpits** (Stefans Meldekanal), die Ausführung übernimmt der Admin-Agent mit
seinem eng gefassten Werkzeug. Das Cockpit bekommt dafür weder Docker-Socket noch SSH noch GHCR-Zugriff und
benachrichtigt niemanden. Auf Servern mit Docker Compose ohne Agenten führt stattdessen ein Skript die freigegebenen Anträge aus
([Update](../../installation.md#8-update), COPI-261); die Freigabe erteilt es nicht. Der Agent holt offene Anträge über die Agenten-API ab und meldet ihren Stand (Ablauf im
Vertrag, [`docs/agenten-api.md`](../../agenten-api.md#der-ablauf-eines-updates-cockpit-update)).

Getestet in `test/update-antrag.test.ts` (Digest-Form und Bestätigung), `test/herkunft.test.ts`,
`test/update-antrag-datenbank.test.ts` (der ganze Weg, je Rolle mit echten Sitzungen: Betriebs-Admin und Mitarbeiter
bekommen beim direkten POST `403`, und es entsteht keine Zeile; ungültiger Digest, fehlende oder veränderte Bestätigung,
fremde Herkunft, Doppelantrag, Rückzug, Transaktion) und `test/zustandsbild-schema-datenbank.test.ts` (Kette,
Rückzug, ein offener Antrag, Migration `0018` hin und zurück). Dass die Rolle `betreuer` in der Oberfläche nicht
vergebbar ist, prüfen `test/berechtigung.test.ts` und `test/einladung-datenbank.test.ts`.

### Modul-Update beantragen (COPI-106)

Im Reiter Module steht je aktives Modul ohne Paket eine Karte (nur Betreuersicht): Version in der Registry und
seit wann sie aktiv ist, **Herkunft** (`bibliothek@<commit>:<pfad>`), „Verfügbar" aus der Versions-Wache
`version-modul-<kennung>` (Text unverändert, vom Admin-Agenten) und der letzte Antrag mit Stand, Grund eines
Fehlschlags, Ziel, Weg zurück und Stufen. Der Antrag läuft wie beim Image, mit eigenen Routen:

1. `POST /einstellungen/modul-update` (`modul`, `ziel`) prüft und zeigt die **Bestätigungsseite** mit Herkunft und
   Ziel-Commit. Abgewiesen werden ein unbekanntes oder inaktives Modul, eines ohne Herkunft aus agent-blueprints (`409`,
   ohne sie kein Pfad und kein Weg zurück), ein Ziel, das kein Commit ist (7–40 Zeichen `0–9a–f`, keine Branches, keine
   Großbuchstaben), der schon eingespielte Commit und ein zweiter offener Antrag für dasselbe Modul.
2. `POST /einstellungen/modul-update/bestaetigen` schreibt die Zeile (`art: modul`) mit `update_beantragt`. Die
   signierte Bestätigung hat einen eigenen Zweck und bindet Konto, Modul, Ziel und die Herkunft von Schritt 1: hat sich
   das Modul inzwischen geändert, gilt sie nicht mehr.
3. Zurückziehen wie beim Image (`POST /einstellungen/update/zurueckziehen`, die Nummer genügt).

Rückmeldungen stehen an der Karte des betroffenen Moduls (`?antrag=…&modul=<kennung>`, nur eine gültige Kennung). Das
Cockpit spielt nichts ein: nach der Freigabe spielt der Admin-Agent erst die View, dann den Block ein; **erledigt** setzt
das Cockpit selbst, wenn `modul-einspielen` eine Version aus dem Ziel-Commit aktiviert. Gleicher Block mit neuer
Herkunft ergibt dafür seit COPI-106 eine neue Version (die Katalogprüfung läuft erneut). Fachmigrationen bleiben
Handarbeit, ein Wartungsfenster gilt nicht (Entscheidungen Stefan/Alex, 01.–02.10.2026; Ablauf im Vertrag,
[`docs/agenten-api.md`](../../agenten-api.md#modul-updates-art-modul-copi-106)).

Getestet in `test/modul-update-datenbank.test.ts` (der ganze Weg mit Rollen, Bestätigung, Freigabe per Commit,
Erledigt-Beleg, Grund, Rückweg, Regeln der Migration) und `test/status-versionen.test.ts` (die Karte).

### Update mit einem Klick (COPI-140)

Meldet die Versions-Wache ein Ziel (`update`, siehe oben und Vertrag), zeigt die Karte „Cockpit" bzw. die des Moduls
„Update verfügbar: <Version bzw. Kurz-Commit> · <Hinweis> · seit <Datum>" und den Knopf **„Update installieren"**. Er
schickt an dieselben Routen nur `quelle=wache`, kein Ziel: das Ziel liest der Server aus dem jüngsten Befund der Wache.
Die Bestätigungsseite bleibt (signiert, Herkunft, ein offener Antrag, Rückzug, Protokoll wie oben) und trägt die Quelle
weiter; beim Bestätigen prüft der Server das Ziel noch einmal. Meldet die Wache inzwischen ein anderes, kommt die
Bestätigung mit dem neuen Ziel und einem Hinweis zurück (`409`), meldet sie keins mehr, entsteht kein Antrag (`409`).

- **Kein Knopf**, solange ein Antrag offen ist (die Karte zeigt dessen Stand), wenn das Ziel schon läuft, und bei einem
  Modul, dessen Herkunft nicht unter `module/<kennung>.cockpit.yaml` liegt: dort steht „Herkunft nicht unter module/:
  Update nur per Server-Konsole", und die Routen nehmen keinen Antrag an (`409`, Anlass COPI-143).
- **Gleich nach einem Update** nennt die Wache oft noch das alte Ziel, weil sie nur in ihrem Takt prüft. Läuft es schon (gleicher
  Digest bzw. Commit) oder läuft eine neuere Version, steht die Karte auf „Aktuell“, und auch Seitenleiste und Übersicht melden
  kein Update mehr.
- **Notweg:** die Eingabe von Digest bzw. Commit steht eingeklappt unter „Bestimmten Stand wählen" (etwa für den Weg
  zurück); nach einer falschen Eingabe ist sie offen.
- **Hinweis „Update verfügbar":** unten in Seitenleiste und Schublade steht neben der Version ein Link-Symbol zu Verwaltung → Updates,
  nur mit `technik_sehen` (`status/update-hinweis.ts`). Ist ein Update installierbar, trägt der Eintrag „Verwaltung" der Seitennavigation einen Hinweispunkt.

Getestet in `test/status-versionen.test.ts` (Zeile, Knopf, offener Antrag, laufendes Ziel, nur Server-Konsole),
`test/layout.test.ts` (Formulare ohne Ziel, Notweg, Punkt), `test/modul-update-datenbank.test.ts` und
`test/update-antrag-datenbank.test.ts` (Klick → Bestätigung mit Ziel, veraltetes Ziel, kein Ziel, offener Antrag,
Kundenrollen) und `test/versionen-anzeige-datenbank.test.ts` (Punkt je Rolle).

### Freigabemodus: Rückfrage oder direkt (COPI-141)

Für den Betreuer (Recht `update_beantragen`) gibt es den Block **Freigabe von Updates**, für das **Cockpit** im Reiter
System und für die **Module** (nicht je Modul) im Reiter Module entweder **Mit Rückfrage** (Standard, der Ablauf oben; gefragt wird auf dem Weg, der für die Instanz eingerichtet ist) oder **Direkt
installieren**. Bei „direkt" ist die Bestätigung im Cockpit die Freigabe: der Antrag steht in derselben Transaktion auf
`freigegeben` (beim Image mit der Version aus dem Wachen-Ziel, Protokoll `update_freigegeben` mit `weg: direkt`), und
der Admin-Agent spielt ihn ohne Rückfrage ein. Ausgeführt wird weiterhin nur vom Agenten
([ADR 0002](../../adr/0002-freigabe-direkt.md), Entscheidung Stefan 13.10.2026).

- **Umschalten:** `POST /einstellungen/freigabe` (`bereich`, `modus`). Auf „direkt" folgt eine Bestätigungsseite, zurück
  auf die Rückfrage gilt sofort. Jede Änderung ist eine neue Zeile in `cockpit.update_freigabemodus` (nur anhängen,
  Migration `0050`) und ein Protokolleintrag `update_freigabemodus_geaendert` (alt → neu), wer und wann steht am Schalter.
- **Snapshot:** der Modus wird beim Antrag in `eingriff.freigabe_modus` festgeschrieben; ein späterer Wechsel ändert
  keinen laufenden Antrag. Die Agenten-API liefert ihn mit.
- **Nur mit Ziel der Wache:** der Notweg „Bestimmten Stand wählen" bleibt immer bei der Rückfrage (ein von Hand gewählter
  Stand, oft der Weg zurück, bekommt eine zweite Prüfung; beim Image fehlte die Version für den Erfolgsbeleg). Die
  Bestätigungsseite sagt, was gilt („Freigeben und installieren" bzw. „Antrag stellen"); wurde inzwischen umgeschaltet,
  entsteht nichts, und sie kommt mit dem geltenden Modus zurück (`409`).
- **Rückzug:** ein direkt freigegebener Antrag lässt sich zurückziehen, bis der Agent `laeuft` meldet (neue Kante
  `freigegeben → zurueckgezogen`, nur bei `direkt`, in der Datenbank geprüft). Mit Rückfrage freigegeben bleibt wie
  bisher.

Getestet in `test/freigabe-modus-datenbank.test.ts` (Umschalten mit Bestätigung und Protokoll, nur Betreuer, beide Modi je
Art, Notweg, Snapshot, geänderter Modus, Rückzug, Regeln der Migration) und `test/status-versionen.test.ts` (Karte).

### Automatisch installieren (COPI-142)

Der dritte Freigabemodus **Automatisch installieren**, getrennt für Cockpit und Module, Standard bleibt die Rückfrage
([ADR 0003](../../adr/0003-update-automatisch.md), Entscheidung Stefan 13.10.2026). Dann stellt das Cockpit den Antrag
**selbst**, sobald die Versions-Wache ein Update meldet, und gibt ihn wie bei „direkt" sofort frei. Ausgeführt wird
weiterhin nur vom Update-Dienst des Servers (dem Admin-Agenten oder dem Skript für Docker Compose).

- **Der Planer** (`src/status/update-planer.ts`) läuft jede Minute im Server-Prozess, ein Lauf überholt den anderen nicht.
  Er nutzt denselben Antragsweg wie der Klick (Sperre des Bereichs, höchstens ein offener Antrag, Protokoll), nur ohne
  Bestätigungsseite: `update_beantragt` und `update_freigegeben` tragen `weg: automatisch`, Antragsteller ist das Konto,
  das den Bereich auf „automatisch" gestellt hat (nur solange es ein aktiver Betreuer ist).
- **Wann:** das Cockpit-Image nur **dienstags 07:00–09:00** (Europe/Berlin, das Wartungsfenster aus dem Vertrag), nur mit
  Ziel-Version und bekanntem laufendem Digest; Module jederzeit, nur mit Herkunft unter `module/`.
- **Keine neue Hauptversion:** Ist die Hauptversion des gemeldeten Cockpit-Ziels höher als die laufende (etwa 3.0.0 bei
  2.x), stellt das Cockpit keinen Antrag (COPI-261). Die Karte sagt das; installiert wird sie von Hand.
- **Schleifenschutz:** höchstens ein automatischer Antrag je Cockpit bzw. Modul und Kalendertag. Kein neuer für ein Ziel,
  auf das ein Antrag `fehlgeschlagen` ist (gleich ob von Hand oder automatisch) oder dessen automatischer Antrag
  zurückgezogen wurde — bis die Wache ein anderes Ziel meldet. Ein hängender Antrag ist offen und verhindert jeden neuen;
  Fehlschlag und Hängen meldet weiter die Wache des Agenten (rot). Die Karte sagt, was die Automatik gerade tut
  („Wird automatisch installiert …", „frühestens morgen", „Automatik für dieses Ziel gesperrt"); der Knopf „Update
  installieren" bleibt.
- **Datenbank** (Migration `0052`): `update_freigabemodus.modus` kennt `automatisch`; `eingriff.automatisch` (nach dem
  Antrag fest, nur mit `freigabe_modus = direkt`). Die Agenten-API liefert das Feld mit; für den Agenten ist ein
  automatischer Antrag ein direkter.
- **Ein Klick** im Modus „automatisch" verhält sich wie bei „direkt"; der Notweg bleibt bei der Rückfrage.

Getestet in `test/update-planer-datenbank.test.ts` (Modi, Wartungsfenster, Tageslimit je Modul, Sperre nach Fehlschlag
und Rückzug, offener Antrag, ohne Update, Herkunft, Konto, Idempotenz, Regeln der Migration), `test/update-planer.test.ts`
(Zeitgrenzen, Sommer-/Winterzeit), `test/freigabe-modus-datenbank.test.ts` (Umschalten, Klick, Karte, Agenten-API) und
`test/status-versionen.test.ts` (Sätze der Karte).

### Der Reiter Module (COPI-261)

Ein Modul, dessen Eintrag in der Datenbank kaputt ist, nennen die Reiter Module und Agenten mit seiner Kennung und dem Satz
„Das Manifest dieses Moduls ist ungültig.“; die übrigen Module bleiben sichtbar, und sein Paket-Update wird weiter angeboten.

**Module aus Paketen** (mit dem Recht „Module installieren“): je Modul die installierte und die neueste Version, wann
zuletzt erfolgreich geprüft wurde, die Quelle und, wenn die letzte Prüfung scheiterte, der Grund. Der Installer sucht alle 6 Stunden;
ist GitHub nicht erreichbar, bleibt die zuletzt gefundene Version stehen. Vorabversionen werden nur vorgeschlagen, wenn
schon eine installiert ist.

- **Jetzt prüfen** merkt die Suche für alle Module vor, je Modul höchstens einmal in der Minute; das steht im Protokoll.
- **Update prüfen** lässt den Installer das Paket der gefundenen Version prüfen und führt auf die Prüfseite
  ([Module hinzufügen](module.md#module-hinzufügen-copi-261)). Erst dort beantragen Sie die Installation.
- Eine **neue Hauptversion** und eine **fremde Quelle** (alles außerhalb von `github.com/Stefan39/`) stehen an der Karte.
- Der Knopf fehlt, solange für das Modul eine Installation oder ein Update offen ist oder der Installer sich nicht meldet;
  die Karte sagt, warum.

**Offene Installationen** stehen darüber unter „Modul-Installationen“ mit Name, Version, Quelle und Stand. Zurückziehen und
den Grund eines Fehlschlags finden Sie unter Verwaltung → Module.

**Module ohne Paket** (nur Betreuersicht) behalten ihre Karte mit Herkunft und Antrag wie oben. Solange eine Installation
ihres Moduls offen ist, bieten sie kein Update an.

Der **Freigabemodus für Module** gilt auch für Pakete: Bei „Direkt installieren“ gibt die Bestätigung die Installation frei.
**„Automatisch installieren“ gilt nicht für Module aus Paketen:** Deren Updates bestätigen Sie selbst.

Ein neues Paket-Update meldet außerdem die Glocke mit Modul und Version; der Eintrag führt auf diesen Reiter. Ein Punkt an
„Verwaltung“ und am Reiter Module zeigt, dass ein Update bereitsteht.

### Gescheiterte Updates

Steht ein Antrag (Cockpit-Image oder Modul) auf `fehlgeschlagen`, meldet das Cockpit das innerhalb einer Minute einmal als
Ereignis **Update fehlgeschlagen** (Störung): in der Glocke bei allen, die die Technik sehen, und über Regeln und
persönliche Wege. Das gilt, gleich wer den Fehlschlag meldet, Admin-Agent oder Server-Kommando `kern-update`. Der Grund
steht nur beim Antrag, dorthin führt auch der Eintrag in der Glocke: beim Cockpit-Image im Reiter **System** unter
Verwaltung → Updates, beim Modul im Reiter **Module** an der Karte des Moduls.

### Selbstmeldung beim Start

Beim Start schreibt das Cockpit **Version und Digest** nach `cockpit.instanz` — eine Zeile, jeder Start ersetzt sie —,
**bevor** es lauscht: wer auf `/gesund` antwortet, hat sich gemeldet.

**Erfolgsbeleg (COPI-41).** **Nimmt das Cockpit Anfragen an** (seit COPI-261 erst nach dem Lauschen, kurz nach der Meldung),
belegt es ein Update: steht ein Eingriff `cockpit-image`
in `laeuft`, dessen Ziel-Digest der gemeldete Digest ist und dessen Ziel-Version die gemeldete Version ohne den Commit
(`1.5.0+89abcde` → `1.5.0`), setzt das Cockpit ihn auf `erledigt` und schreibt `update_erledigt` (Akteur `system`); im
Log steht „Update belegt". Erfolg heißt „ein Cockpit mit dem Ziel hat sich gemeldet", nicht „der Befehl lief durch" —
und das sagt nur das Cockpit selbst, nie ein Agent. Ein anderer Digest, das alte Image mit dem neuen Digest aus der
Umgebung, ein fehlender Digest, eine Vorabversion derselben Nummer oder eine Zeile, die nicht `laeuft` ist: nichts wird
belegt, und die Zeile hängt nach 15 Minuten. Beleg und Eintrag gelten zusammen oder gar nicht; die Meldung steht schon vorher.

- **Version** = Build-Argument `COCKPIT_VERSION` (SemVer) + `+` + die ersten 7 Zeichen von `COCKPIT_COMMIT`, etwa
  `1.4.0+0123456`. Ohne Build-Argumente `<package.json>+lokal`. Eine kaputte Beschriftung hält den Start nicht auf
  (dann gilt `package.json`, mit Hinweis).
- **Digest** = `COCKPIT_IMAGE_DIGEST` aus der Compose-Datei. Ein Image kann seinen eigenen Digest nicht enthalten
  ([`docs/adr/0001-digest-aus-der-umgebung.md`](../../adr/0001-digest-aus-der-umgebung.md)). **Nie erfunden:** fehlt
  er oder ist er kaputt, bleibt er NULL, mit Hinweis im Log (ohne den Wert).
- Scheitert das Schreiben, startet das Cockpit nicht (Exit 1).

Getestet in `test/status-instanz.test.ts` (die Regeln), `test/instanz-speicher-datenbank.test.ts`,
`test/start-pruefung-prozess-datenbank.test.ts` (der echte Serverprozess meldet sich), `test/image-version.test.ts`
(Dockerfile, `release.yaml`, `ci.yaml` und Compose-Fragment passen zueinander) und im Smoke-Test des Images
(`docker/smoke-schema.sh`, Gate 6: das gestartete Image meldet genau die gebaute Version und den Digest). Die Seite:
`test/status-versionen.test.ts` und `test/einstellungen-datenbank.test.ts` (je Rolle, mit echten Sitzungen).
