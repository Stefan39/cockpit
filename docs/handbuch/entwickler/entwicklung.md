# Lokal entwickeln, testen, Quality Gates

[Zurück zum Handbuch](../README.md)

## Lokal entwickeln und testen

Voraussetzung: Docker Desktop und Node 24 (`.nvmrc`). Den ganzen Stack steuert
das Skript `./dev` im Repo-Root — ohne Variablen zu setzen und ohne die
Reihenfolge der Schritte zu kennen:

```bash
./dev up      # alles starten; Strg+C beendet alles wieder
./dev down    # aufräumen, falls doch etwas hängen geblieben ist
```

| Befehl | Wirkung |
| --- | --- |
| `./dev up` | Legt `.env` aus `.env.example` an (falls sie fehlt) und lädt sie, erzeugt das Dev-Zertifikat, startet Postgres und Mailpit (wartet, bis beide gesund sind), führt `npm run migrate` und `npm run assets` aus und startet Dev-Server und Asset-Watcher im Vordergrund. **Strg+C beendet alles**, auch die Container; die Daten bleiben erhalten. |
| `./dev down` | Beendet alles, auch wenn das Terminal vorher weg war oder ein Prozess abgestürzt ist: erst die eigenen Dev-Prozesse, dann die Container. Meldet am Ende, ob die Ports 3000, 5432, 1025 und 8025 frei sind, und nennt sonst den Verursacher. Darf beliebig oft aufgerufen werden. |
| `./dev status` | Zeigt Container, belegte Ports (mit Verursacher) und die laufenden Dienste. |
| `./dev test [Argumente]` | `npm test` mit geladener `.env`; Argumente gehen an Vitest, z. B. `./dev test test/geheimnis-datenbank.test.ts`. Startet Postgres, falls es nicht läuft, und stoppt es danach wieder. |
| `./dev coverage` | Wie `./dev test`, aber `npm run coverage` (Gate 3). |
| `./dev reset` | Löscht die Dev-Datenbank (Docker-Volume) nach Rückfrage. Das nächste `./dev up` legt sie neu an, und der Dev-Server gibt ein frisches Erststart-Token aus. |
| `./dev demo` | Füllt die Dev-Datenbank mit realistischen Demodaten: sechs Wachen mit Befund-Verlauf über 7 Tage und dem Beispiel-Modul „Server & Dienste". Startet Postgres bei Bedarf, lässt es aber laufen. Wiederholbar — räumt vorher nur die eigenen Zeilen ab (Präfix `demo-`). |
| `./dev vorschau --rolle <rolle> [--port N]` | Startet das Cockpit gegen die Dev-Datenbank mit einer eingesetzten Sitzung für `betreuer`, `betriebs_admin` oder `betrieb_mitarbeiter` — angemeldet, zweiter Faktor aktiv, ohne Anmeldeformular und ohne Passkey. Standard-Port 3100 (nie 3000). |

Ist beim Start ein Port schon belegt — etwa weil der Stack eines anderen Projekts
noch läuft (Postgres auf 5432) —, bricht `./dev up` ab, statt zu scheitern, nachdem
schon etwas gestartet wurde. Die Meldung nennt den Verursacher (Container oder
Prozess); dort zuerst herunterfahren, dann erneut `./dev up`. Bei einer anderen
Node-Version als in `.nvmrc` warnt das Skript, startet aber trotzdem. Beim
Arbeiten an Views oder am Stylesheet ist der Asset-Watcher schon dabei (siehe
[Oberfläche und Stylesheet](oberflaeche.md)): jede Änderung baut neu, ein Neuladen im Browser
genügt.

**Die `.env` wird per Shell geladen.** Werte mit Leerzeichen oder
Sonderzeichen (`$`, `!`, `#`, `;`, `"` …) gehören deshalb in **einfache**
Anführungszeichen; darin ist alles wörtlich. Doppelte Anführungszeichen mit
`$` darin, ein nicht geschlossenes Anführungszeichen oder eine Zeile ohne
`NAME=Wert` lassen `./dev up` und `./dev test` abbrechen, bevor etwas startet.
Die Meldung nennt Zeile und Namen, nie den Wert
(`docker/env-pruefen.sh`). Sonst liefe der Dev-Server mit einer halb
geladenen Umgebung an, etwa ohne VAPID-Schlüssel. Secrets am besten gleich
ohne Sonderzeichen erzeugen: `openssl rand -hex 32`. Halb eingerichtete Paare
(Koordinator-URL ohne `_SECRET`, nur ein VAPID-Schlüssel) meldet `./dev` als
Warnung.

**Einzelschritte ohne `./dev`** — etwa für eine IDE-Run-Konfiguration. Das ist
genau die Reihenfolge, die `./dev up` abarbeitet:

```bash
npm ci
npm run dev:stack                 # Postgres + Mailpit starten (erzeugt vorher das Dev-Zertifikat)
cp .env.example .env
set -a && . ./.env && set +a      # Variablen in die Shell laden — die Anwendung liest .env nicht selbst
npm run migrate                   # Schema `cockpit` anlegen
npm run assets                    # Stylesheet und Schriften bauen (ohne sie startet die Anwendung nicht)
npm run dev                       # Fastify-Dev-Server mit Autoreload
npm run assets:watch              # optional, zweites Terminal: baut bei Views-/Stylesheet-Änderungen neu
npm run dev:stack:down            # Postgres + Mailpit stoppen (Daten bleiben)
```

| Was | Wo |
| --- | --- |
| Cockpit | http://localhost:3000 |
| Erststart-Link | im Terminal des Dev-Servers: `http://localhost:3000/erststart/<TOKEN>` |
| Mailpit (empfangene Mails) | http://localhost:8025 |
| SMTP (STARTTLS) | `localhost:1025` |
| Postgres | `localhost:5432`, Benutzer `postgres`, Passwort `dev`, Datenbank `cockpit` |

Alle Ports sind nur an `127.0.0.1` gebunden. Der Mailversand erzwingt auch
lokal STARTTLS; Mailpit bietet es mit dem selbstsignierten Zertifikat aus
`docker/dev-certs.sh` an (gitignored, nur lokal), dem der Server über
`NODE_EXTRA_CA_CERTS` vertraut. Die Zertifikatsprüfung bleibt eingeschaltet.

**Erststart durchspielen:** Link aus dem Terminal öffnen, Konto anlegen,
TOTP mit einer Authenticator-App einrichten, Code bestätigen. Danach führt
http://localhost:3000 auf die Anmeldeseite; nach dem Abmelden geht es über
`/anmelden` mit Passwort und Code wieder hinein.

**Zurücksetzen** (leere Datenbank, neues Erststart-Token):

```bash
./dev reset   # löscht die Dev-Datenbank nach Rückfrage
./dev up      # legt sie neu an; der Dev-Server gibt beim Start ein frisches Token aus
```

Ohne `./dev reset` bleiben die Daten erhalten — auch über `./dev down` und
Neustarts des Rechners hinweg. (Manuell entspricht `reset` einem
`docker compose -f docker/compose.dev.yaml down -v`.)

Ohne Docker genügt ein beliebiger erreichbarer Postgres über `DATABASE_URL`;
dann entfallen Mailpit und die `SMTP_*`-Variablen, und die Einladungsroute
wird nicht registriert.

**Demodaten und Rollen-Vorschau.** Für Oberflächenänderungen, die
sich wie auf einem echten Server ansehen lassen sollen — in jeder Rolle, ohne
Erststart und ohne Passkey:

```bash
./dev demo                              # Demodaten einspielen (wiederholbar)
./dev vorschau --rolle betreuer         # Cockpit als Betreuer, http://localhost:3100
./dev vorschau --rolle betriebs_admin --port 3101   # mehrere Rollen parallel, je ein Port
```

`./dev demo` legt sechs Wachen mit einem Befund-Verlauf über 7 Tage an
(Container, Plattenplatz, Erreichbarkeit, Zertifikat, Datensicherung, dazu
eine rein interne, die nie kundensichtbar ist) und spielt das Beispiel-Modul
„Server & Dienste" ein (`docs/beispiele/`). Aktueller Stand:
Erreichbarkeit rot, Zertifikat überfällig (gelb), der Rest grün — dazwischen
ein paar gelbe/rote Episoden. Alle Kennungen tragen das Präfix `demo-`: ein
erneuter Lauf räumt vorher nur diese eigenen Zeilen ab, nichts sonst.

Wer die Demodaten mit Cockpit 2.12 eingespielt hat, baut die Dev-Datenbank vor Migration 0091 neu auf (`./dev reset`,
`./dev up`, `./dev demo`): Das Demo-Paket hatte damals kein View-Schema, und daran scheitert die Migration.

`./dev vorschau` startet den echten Server (`buildApp`) gegen die Dev-
Datenbank, aber mit einer eingesetzten Sitzung statt eines Logins — dieselbe
Technik wie in den Datenbank-Tests (`sitzungLesen`/`zugangLesen`,
`src/server/app.ts`). Es baut die Assets vorher frisch, genau wie `./dev up`.
Beide Werkzeuge liegen unter `scripts/dev/` (nicht in `src/`, nie im Image)
und brechen ab, sobald `NODE_ENV=production` ist oder `DATABASE_URL` nicht
auf `localhost`/`127.0.0.1`/`::1` zeigt — das gilt auch für den Löschschutz,
den `./dev demo` zum Abräumen der eigenen Demodaten kurz lokal aushebelt
(„Nie löschen, nur markieren").

## Quality Gates

Was die Gates schützen, steht in den [Architektur-Leitplanken](../../architektur-leitplanken.md).

```bash
npm run typecheck  # Gate 1 — TypeScript strict
npm run lint        # Gate 2 — ESLint
npm run coverage    # Gate 3 — Vitest + Coverage
npm run dupes        # Gate 4 — jscpd, Schwelle ≤ 1 %
```

**Handbuch-Wächter:** `test/handbuch-sprache.test.ts` läuft mit Gate 3 und verbietet in allen Teilen Ticketnummern, Epic- und
Punktnummern, ADR-Nummern ohne Link, Personennamen und Vertröstungen auf spätere Versionen, in den Teilen für Benutzer und
Administratoren außerdem Quelltextpfade, Tabellennamen, Routen, Statuscodes und Hinweise auf Tests. Trifft er einen normalen Satz,
machen Sie das Muster in `scripts/handbuch/regeln.ts` enger und nehmen den Satz in die Beispiele auf, die der Test durchlassen muss;
eine Ausnahmeliste für Seiten gibt es nicht.

**Gate 3 nur mit Testdatenbank aussagekräftig:** Ohne `TEST_DATABASE_URL`
überspringt Vitest die Datenbank-Tests (darunter Erststart,
Einladung, Anmeldung, Konto-Verfall, Betreuer-Regeln, Protokoll, Server-Kommando,
zweiter Faktor, Passkey, Entsperrung, die Abnahme der Anmeldung, der Routen-Test, die Migrationen, das Schema des Zustandsbilds, die Agenten-API,
die Übersicht, Agenten und Zeitplan, die Einstellungen, die Selbstmeldung, die Meldungen und die Messreihe der rohen Auth-Endpunkte)
und meldet trotzdem grün; zu Beginn des Laufs steht dazu ein Hinweis. Lokal also
mit Testdatenbank prüfen — `./dev coverage` lädt die `.env` (mit `TEST_DATABASE_URL`),
startet Postgres bei Bedarf und stoppt es danach wieder:

```bash
./dev coverage
```

Die Datenbank-Tests **räumen ihre Datenbank ab** (Konten, Einladungen, Token).
Deshalb gilt:

- Sie lesen ausschließlich `TEST_DATABASE_URL`, **nie** `DATABASE_URL`, die
  Datenbank von `npm run dev`. Eine Shell mit geladener `.env` richtet die Tests
  also nicht versehentlich auf die Dev-Daten.
- Der Datenbankname muss auf `_test` enden (Buchstaben, Ziffern, Unterstrich),
  sonst bricht der Lauf ab, bevor ein Test etwas löscht. Das gilt auch für eine
  einzelne Testdatei.
- Die Testdatenbank `cockpit_test` wird beim ersten Lauf angelegt und migriert,
  falls sie fehlt (über die Wartungsdatenbank `postgres` desselben Servers; der
  Dev-Postgres erlaubt das). Ein `./dev reset` nimmt sie mit, der nächste Lauf
  legt sie neu an. `npm run migrate` ist dafür nicht nötig.
- Die Testdateien laufen **parallel** (`./dev test`). Dazu legt das `globalSetup`
  nach dem Migrieren je Vitest-Worker eine Kopie an (`cockpit_w1_test` bis `cockpit_w6_test`, in der CI zwei;
  `CREATE DATABASE … TEMPLATE cockpit_test`, mit gesetztem `cockpit.testdaten_loeschen`). Jeder Worker arbeitet nur
  in seiner Kopie (`VITEST_POOL_ID`, gelesen in `test/testdatenbank.ts`); `cockpit_test` selbst ist nur die Vorlage.
  Die Kopien werden bei jedem Lauf ersetzt, weil sie den Stand der Vorlage haben müssen. Neue Tests lesen die URL
  darum über `testDatenbankUrl` aus `test/testdatenbank.ts`, nie aus `process.env`. Postgres braucht dafür die
  Standardgrenze von 100 Verbindungen.
- `.env.example` enthält die Variable; `./dev test` und `./dev coverage` laden die
  `.env` selbst. Wer `npm test` direkt aufruft, muss sie vorher in die Shell laden
  (`set -a && . ./.env && set +a`). Die CI setzt dieselbe Variable.

Der Dev-Postgres ist wie in der CI Version 16.

Docker-Build lokal (Gate 6; braucht Docker, läuft sonst nur in der CI):

```bash
docker build -f docker/Dockerfile -t cockpit:lokal .
# Stylesheet und Schriften aus dem Image, unveränderlich ausgeliefert, keine Build-Werkzeuge darin:
sh docker/smoke-assets.sh cockpit:lokal
# Der Weg einer neuen Instanz gegen eine LEERE Datenbank (Nutzung im Kopf des Skripts):
SMOKE_URL=http://localhost:3105 sh docker/smoke-schema.sh cockpit:lokal \
  postgres://postgres:dev@host.docker.internal:5432/cockpit_smoke -p 3105:3000
# Module mit eigenem Code: Installer, Aufseher und das gemeinsame Volume; legt Netz und Datenbank selbst an, knapp zwei Minuten:
sh docker/smoke-code.sh cockpit:lokal
# Das Update-Skript für Server, mit Abbrüchen und Fehlern; nur lokal, nicht in der CI, rund eine Viertelstunde. Pflicht nach Änderungen an
# docker/cockpit-aktualisieren.sh, docker/compose.fragment.yaml oder kern-update:
sh docker/smoke-aktualisieren.sh cockpit:lokal
```

**CI (Gate 6).** Der Docker-Job startet eine leere PostgreSQL und lässt `docker/smoke-schema.sh` den Weg
einer neuen Instanz nachspielen: Start ohne Schema (Exit 3 mit Meldung), `migrieren`, zweiter Aufruf tut
nichts, `--status` zeigt nichts Offenes, danach Start und Antwort auf `/gesund`. Das Skript läuft auch
lokal (Nutzung im Kopf der Datei).

**Migrationen im Test.** `test/migrationen-datenbank.test.ts` geht die ganze Kette rückwärts durch alle Migrationen
bis zur leeren Datenbank und wieder vorwärts. Die `down` von `0001` entfernt auch das
Verzeichnis der Migrationen; der Runner trägt den Eintrag deshalb nur nach, wenn es noch da ist.
