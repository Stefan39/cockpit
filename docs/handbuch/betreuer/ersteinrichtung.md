# Ersteinrichtung: der Assistent

[Zurück zum Handbuch für Betreuer](README.md)

Nach dem ersten zweiten Faktor führt das Cockpit den Betreuer auf die Seite **Ersteinrichtung** (`/einrichtung`). Sie prüft, ob die Instanz so läuft, wie sie bei der Installation gedacht war. Es gibt keinen Zwang: Wer die Seite verlässt, findet auf der Übersicht den Hinweis „Einrichtung abschließen“, solange ein Pflichtschritt offen ist.

![Der Assistent auf dem Desktop](../bilder/betreuer-einrichtung-desktop.png)

![Der Assistent auf dem Telefon](../bilder/betreuer-einrichtung-mobil.png)

## Wer sie sieht

Jede gültige Betreuer-Person, der Hauptbetreuer wie weitere Betreuer. Betriebs-Admins und alle anderen bekommen die Adresse als unbekannte Seite (404). Die Seite zeigt nur und schreibt nichts; geschrieben wird erst, wenn Sie einen Schritt bestätigen, überspringen oder die Testmail senden.

## Die Schritte

| Schritt | Pflicht | Was er tut |
| --- | --- | --- |
| Domain bestätigen | ja | Zeigt `COCKPIT_DOMAIN` und vergleicht sie mit der Adresse, unter der Sie das Cockpit geöffnet haben. Stimmen sie nicht überein, steht eine Warnung da, und die Bestätigung ist erst unter der festgelegten Adresse möglich. Ohne `COCKPIT_DOMAIN` ist der Schritt nicht möglich. |
| Passkey einrichten | nein | Verweist auf Mein Konto. Hat Ihr Konto einen Passkey, gilt der Schritt als erledigt; ist die Authenticator-App aktiv, können Sie ihn überspringen. |
| SMTP-Testmail | ja | Schickt eine Testmail an Ihre Adresse. Erledigt ist der Schritt nur, wenn der Versand ohne Fehler hinausgeht. Scheitert er, steht ein kurzer Code da (`mail-fehler`), nie der Text des Mailservers. Ohne `SMTP_HOST` und `SMTP_FROM` ist der Schritt nicht möglich; SMTP lässt sich im Cockpit nicht ändern, sondern nur in der Umgebung der Installation. |
| KI-System prüfen | nein | Zeigt, ob der Koordinator-Agent angebunden ist (`COCKPIT_KOORDINATOR_URL` und `COCKPIT_KOORDINATOR_SECRET`). |
| Kanäle einrichten | nein | Verweist auf [Kanäle und Regeln](../admin/kanaele.md). |
| Betriebs-Admin einladen | nein | Verweist auf die Einladung. Auf der Instanz eines Kunden darf die Betreuung einen Betriebs-Admin nur einladen, solange es keinen aktiven gibt; ist einer da, gilt der Schritt als erledigt. |

Optionale Schritte lassen sich bestätigen („Als erledigt markieren“) oder überspringen; die Seite merkt sich den Unterschied. Pflichtschritte lassen sich nicht überspringen.

## Wann der Assistent abgeschlossen ist

Wenn Domain und SMTP-Testmail erledigt sind. Dann verschwindet der Hinweis auf der Übersicht, und nach dem ersten Faktor führt das Cockpit wieder auf die Übersicht. Ohne SMTP bleibt die Einrichtung deshalb offen, bis der Mailversand in der Umgebung gesetzt ist und die Instanz neu gestartet wurde. Die Seite bleibt erreichbar; die übrigen Schritte lassen sich jederzeit nachholen.

## Bestehende Instanzen

Eine Instanz, die beim Umstieg auf 2.0 schon einen aktivierten Benutzer hat, gilt als eingerichtet: die Migration trägt Domain und SMTP als erledigt ein (Weg `migration`). Der Assistent erscheint dort nicht.

## Betreiber-Instanz

Auf einer Instanz mit `COCKPIT_BETREIBER_INSTANZ=ja` verhält sich der Assistent gleich.

## Installer einrichten (freiwillig)

Mit dem Installer kommen Module als Paket aus einem öffentlichen Repo auf github.com auf die Instanz, ohne Server-Kommando je Modul (COPI-261). Er ist ein eigener Dienst `cockpit-installer` aus demselben Image. **Ohne ihn läuft die Instanz unverändert weiter.** Er hat keinen Port und keinen Docker-Socket, startet keine fremden Programme und bekommt weder das Sitzungsgeheimnis noch Mailzugang noch Schlüssel.

Voraussetzungen: PostgreSQL 16 oder neuer, ein Superuser dieser Datenbank (einmalig, für die Rollen), Zugriff vom Server auf `api.github.com` und `codeload.github.com` über HTTPS (für eine [private Modulquelle](#private-modulquelle-mit-lizenzschlüssel) auch auf diese). Das Cockpit ist auf dem Stand des Images (`migrieren`).

### Bestehende Instanz: zuerst die Compose-Datei ergänzen

Eine Instanz, die vor 2.8 aufgesetzt wurde, hat den Dienst `cockpit-installer` und die Zeile `COCKPIT_LESER_URL` noch nicht. Ein neues
Image ändert daran nichts, und ohne sie scheitern die Schritte unten. Die Vorlage liegt im Repo beim Tag Ihrer Version:
[`docker/compose.fragment.yaml`](../../../docker/compose.fragment.yaml), für Coolify
[`docker/compose.coolify.yaml`](../../../docker/compose.coolify.yaml).

1. Die `compose.yaml` kopieren (Rückweg).
2. Unter `cockpit` → `environment` diese Zeile ergänzen, wie sie in der Vorlage steht:

   ```yaml
         COCKPIT_LESER_URL: "${COCKPIT_LESER_URL:-}"
   ```

   Dazu das Volume für [Module mit Code](#volume-für-module-mit-code), denn der Block in Schritt 3 nennt es auch.

3. Den ganzen Block `cockpit-installer:` aus der Vorlage unter `services:` einfügen, neben `cockpit`. Heißen die Netze bei Ihnen
   anders als `frontend` und `backend`, nehmen Sie die von `cockpit`.
4. **Überall gilt derselbe Digest**, in beiden `image:`-Zeilen und in `COCKPIT_IMAGE_DIGEST`. Die Vorlage liest ihn aus der `.env`. Steht er
   bei Ihnen noch fest in der Compose-Datei, stellen Sie alle drei Stellen um, sonst findet der neue Block keinen:
   [bestehende Server umstellen](../../installation.md#einmalig-bestehende-server-umstellen), Schritte 1 bis 4.
5. Prüfen, ohne etwas zu starten:

   ```bash
   docker compose --profile installer config --quiet
   docker compose --profile installer config --images | grep stefan39/cockpit
   docker compose --profile installer config | grep -c COCKPIT_LESER_URL
   ```

   Die erste Zeile gibt nichts aus, die zweite nennt nur einen einzigen Digest, die dritte zählt `2`. `config` ohne `--quiet` zeigt
   auch Passwörter: Geben Sie diese Ausgabe nicht weiter.

In Coolify ändern Sie die Compose-Datei des Service genauso: die Zeile und das Volume unter `cockpit`, den Block mit entfernten Kommentarzeichen, der
Digest an vier Stellen (`cockpit-migrieren`, `cockpit`, `COCKPIT_IMAGE_DIGEST`, `cockpit-installer`). Speichern genügt, ausgerollt wird
erst in Schritt 4.

### Volume für Module mit Code

Der Installer und das Cockpit teilen sich das Volume `cockpit-module` (COPI-261): Der Installer legt darin geprüften Code ab, das
Cockpit liest ihn nur. Ohne Volume lehnt der Installer Module mit Code ab, alles andere geht wie bisher. Eine ältere
Compose-Datei bekommt diese Ergänzungen:

```yaml
services:
  cockpit:
    stop_grace_period: 20s
    environment:
      COCKPIT_MODULVERZEICHNIS: "/module"
      COCKPIT_FREMDER_CODE: "${COCKPIT_FREMDER_CODE:-}"
      COCKPIT_CODE_AUS: "${COCKPIT_CODE_AUS:-}"
    volumes:
      - cockpit-module:/module:ro
  cockpit-installer:
    environment:
      COCKPIT_MODULVERZEICHNIS: "/module"
      COCKPIT_FREMDER_CODE: "${COCKPIT_FREMDER_CODE:-}"
    volumes:
      - cockpit-module:/module
volumes:
  cockpit-module:
```

Im Cockpit steht `:ro`, im Installer nicht. Der letzte Abschnitt liegt auf der obersten Ebene; gibt es dort schon `volumes:`, kommt
nur `cockpit-module:` dazu. Das Volume gehört von selbst dem Benutzer `cockpit` des Images. Darin stehen auch die
Datenbankzugänge des Modulcodes: Geben Sie seinen Inhalt nicht weiter. `docker compose down -v` löscht es; der
Installer füllt es dann aus den eingetragenen Quellen wieder, solange es sie noch gibt, und vergibt neue Zugänge ([Abgleich](../../modul-code.md#abgleich)).
Beim ersten Mal schreibt er einen leeren Stand, und das Cockpit startet einmal neu.

**Bestehende Instanz, Schritt für Schritt:**

1. Die `compose.yaml` kopieren (Rückweg) und die Zeilen oben an den genannten Stellen ergänzen. Die ganze Vorlage ist
   [`docker/compose.fragment.yaml`](../../../docker/compose.fragment.yaml), für Coolify
   [`docker/compose.coolify.yaml`](../../../docker/compose.coolify.yaml).
2. `stop_grace_period: 20s` nicht vergessen: Ohne die Zeile wartet Docker beim Anhalten nur 10 Sekunden und bricht das Cockpit dann ab.
3. `docker compose config --quiet` gibt nichts aus, wenn die Datei stimmt.
4. `docker compose up -d`. **In Coolify** die Compose-Datei des Service ändern, speichern und neu ausrollen („Redeploy“).
5. Als Betreuer **Verwaltung → Module** öffnen: Dort steht nach spätestens einer Minute „Module mit Code: bereit“.

| Anzeige | Bedeutung |
| --- | --- |
| „Module mit Code: bereit“ | Der Installer hat in das Volume geschrieben, und das Cockpit hat es gelesen. |
| „… nicht eingerichtet. Dem Cockpit fehlt das Modulverzeichnis …“ | Beim Dienst `cockpit` fehlt `COCKPIT_MODULVERZEICHNIS`. |
| „… nicht eingerichtet. Das Modulverzeichnis ist da, aber …“ | Beim Dienst `cockpit-installer` fehlt die Variable oder das Volume, er läuft nicht, oder beide haben verschiedene Volumes. |

Die Zeile sieht nur die Betreuung.

**Module aus fremden Quellen** dürfen erst Code mitbringen, wenn Sie das Repo erlauben, bei `cockpit` **und** `cockpit-installer`
gleich, in der `.env` oder in Coolify als Umgebungsvariable:

```dotenv
COCKPIT_FREMDER_CODE=besitzer/repo,besitzer/anderes
```

Danach `docker compose up -d`. Der Wert kommt nur an, wenn die Zeile `COCKPIT_FREMDER_CODE` von oben bei beiden Diensten steht. Der
Eintrag heißt volles Vertrauen: Der Code läuft im Cockpit und könnte dessen Zugangsdaten lesen. Der Betriebs-Admin muss außerdem bei
jeder Installation und jedem Update zustimmen. Erlaubt ist nur ein Name: Streichen Sie den Eintrag, wenn das Repo umgezogen ist oder den
Besitzer gewechselt hat, denn den frei gewordenen Namen könnte jemand anderes übernehmen.

Ohne diese Zeilen läuft die Instanz unverändert weiter, nur ohne Module mit Code. Mit ihnen besteht das Cockpit aus zwei Prozessen,
einem kleinen Aufseher und dem eigentlichen Cockpit ([Laden und Aufseher](../../modul-code.md#laden-und-aufseher)). Prüfen:

```bash
docker compose exec cockpit ls -ld /module
docker compose exec cockpit touch /module/probe
```

Die erste Zeile nennt `cockpit cockpit`, die zweite scheitert mit `Read-only file system`.

### Störung bei einem Modul mit Code

Das Cockpit startet auch dann, wenn der Code eines Moduls nicht lädt. **Verwaltung → Module** nennt den Grund, die Glocke meldet „Modul
mit Code gestört“.

| Was passiert | Was Sie tun |
| --- | --- |
| Eine neue Version lädt nicht oder bringt das Cockpit zum Absturz, während der Installer sie einspielt | nichts: Er nimmt sie zurück, der Grund steht am Antrag |
| Das Cockpit hängt später im Code eines Moduls | nichts: Nach 30 Sekunden ohne Lebenszeichen beendet der Aufseher es und startet neu |
| Drei Abstürze in fünf Minuten | Das Cockpit läuft ohne Modulcode weiter („Code abgeschaltet“). Eine korrigierte Version installieren; das schaltet den Code wieder ein. Ein Neustart des Containers schaltet ihn auch ein, dann aber mit demselben Fehler |
| Sie wollen den Code selbst abschalten | `COCKPIT_CODE_AUS=ja` in der `.env`, dann `docker compose up -d cockpit`; in Coolify die Variable setzen und neu ausrollen. Zum Einschalten die Zeile wieder entfernen |

Den Verlauf zeigen `docker compose logs cockpit` (Zeilen mit `Aufseher:` und `Modulcode`) und diese Abfrage:

```sql
SELECT gemeldet_am, kennung, status, grund FROM cockpit.modul_code_meldung WHERE kennung IS NOT NULL ORDER BY id DESC LIMIT 20;
```

**Nach dem Zurückspielen einer Sicherung** gleicht der Installer das Volume mit der Datenbank ab. Fehlenden Code nimmt er aus den
[aufgehobenen Paketen](../../modul-code.md#aufgehobene-pakete), sonst aus den eingetragenen Quellen. Steht nach einigen Minuten noch
„Code nicht geladen“, etwa weil die Rolle des Moduls auf dem neuen Server fehlt oder zu einem unsignierten Modul das Repo die Version
nicht mehr hat, installieren Sie das Modul neu.

### Private Modulquelle mit Lizenzschlüssel

Gekaufte oder gemietete Module kommen nicht von GitHub, sondern von einem eigenen Server des Herausgebers (ab Cockpit 2.13). Seine
Adresse und den Lizenzschlüssel bekommen Sie mit der Lizenz. Beides steht in der `.env` neben der `compose.yaml`. **In Coolify**
gehört nur die Adresse zu den Umgebungsvariablen des Service; den Schlüssel tragen Sie in die
[Datei des Installers](#coolify-die-datei-des-installers) ein, nie als Variable:

```dotenv
COCKPIT_PRIVATE_QUELLE=https://module.example.com
COCKPIT_LIZENZSCHLUESSEL=<kunde>:<zugang>
```

Der Schlüssel ist ein Passwort: Er gehört in kein Repo, kein Ticket und keine Mail. Auf der Oberfläche des Cockpits wird er nicht
eingegeben. Die Compose-Datei reicht die Adresse an `cockpit` und `cockpit-installer`, den Schlüssel nur an den Installer. Kommt der
Schlüssel trotzdem beim Cockpit an, etwa über eine `env_file` für alle Dienste, entfernt es ihn beim Start und warnt im Log. Das
ist nur ein Notbehelf, denn Modulcode könnte ihn dort weiter lesen. Erscheint die Warnung, nehmen Sie den Schlüssel aus der
Umgebung des Cockpits.

Der Zugang braucht auch Lesezugriff auf Ihr Lizenz-Repo auf demselben Server: Der Installer liest daraus, was gekauft oder
gemietet ist ([Lizenzdatei](../../modul-manifest.md#lizenzdatei)). Eine ältere Datei bekommt diese Zeilen:

```yaml
services:
  cockpit:
    environment:
      COCKPIT_PRIVATE_QUELLE: "${COCKPIT_PRIVATE_QUELLE:-}"
  cockpit-installer:
    environment:
      COCKPIT_PRIVATE_QUELLE: "${COCKPIT_PRIVATE_QUELLE:-}"
      COCKPIT_LIZENZSCHLUESSEL: "${COCKPIT_LIZENZSCHLUESSEL:-}"
```

In Coolify brauchen beide Dienste die Zeile `COCKPIT_PRIVATE_QUELLE`. Für den Schlüssel gibt es keine Zeile und keine Variable:
Der Installer bekommt ihn aus seiner Datei, dafür braucht er zusätzlich `command` und Ordner-Mount aus der
[Datei des Installers](#coolify-die-datei-des-installers). Stehen Schlüssel oder `COCKPIT_INSTALLER_URL` schon als Variable in
Coolify, folgen Sie [Bestehende Coolify-Instanz umstellen](#bestehende-coolify-instanz-umstellen).

Danach beide Dienste neu anlegen (`docker compose up -d`, in Coolify neu ausrollen). Steht nur einer der beiden Werte da oder hat
einer die falsche Form, startet der Installer nicht und nennt den Grund im Log, ohne den Wert zu nennen. Der Server braucht Zugriff
auf `module.example.com` über HTTPS. Unter **Verwaltung → Module → Hinzufügen** geben Sie dann
`https://module.example.com/<besitzer>/<repo>` und die Version ein. Auf einer Instanz ohne private Module ändert sich ohne die beiden
Werte nichts.

**Kauf und Miete.** Ein Mietende tragen Sie nicht in der Instanz ein, sondern in der Lizenzdatei (`bis`: letzter bezahlter Tag, nie ein
Datum vor heute). Ein gemietetes Modul ruht ab dem 15. Tag danach oder nach 60 Tagen ohne gelesene Datei; was dann gesperrt ist,
steht unter [Wann ein Modul ruht](../../modul-manifest.md#lizenzdatei). Fällt Ihr Server aus oder wird er zurückgespielt, haben Sie
damit 60 Tage, bevor ein gemietetes Modul ruht.

**Lassen Sie beide Werte stehen, solange private Module installiert sind**, auch nach dem Ende einer Kauflizenz. Ohne die Adresse
lädt das Cockpit deren Code nicht mehr. Entfernen Sie nur den Schlüssel, startet der Installer nicht. **Der Servername lässt sich
später nicht wechseln:** Installierte Module hängen an ihm.

Meldet die Prüfung „Das Modul ist mit diesem Lizenzschlüssel nicht erreichbar.“, stimmt der Schlüssel nicht, die Lizenz deckt das
Modul nicht, oder Adresse oder Version sind falsch.

### 1. Passwörter und Adressen in die `.env`

Zweimal `openssl rand -hex 24` (nur Buchstaben und Ziffern, denn die Passwörter stehen in einer Adresse), dann in die `.env` neben der `compose.yaml`:

```dotenv
COCKPIT_INSTALLER_URL=postgres://cockpit_installer:<erstes passwort>@<postgres-dienst>:5432/<datenbank>
COCKPIT_LESER_URL=postgres://cockpit_leser:<zweites passwort>@<postgres-dienst>:5432/<datenbank>
COMPOSE_PROFILES=installer
```

**Zwei Instanzen auf demselben PostgreSQL-Server brauchen eigene Rollennamen**, etwa `cockpit_installer_kunde_a` und `cockpit_leser_kunde_a`: Rollen gelten für den ganzen Server, und `installer-sql` setzt das Passwort jedes Mal neu. Auch die Rollen der Module (`<schema>_modul`) gelten serverweit; dasselbe Schema lässt sich deshalb nur in einer der Instanzen installieren.

Ist schon ein `COMPOSE_PROFILES` gesetzt, hängen Sie `installer` mit Komma an. **In Coolify** gibt es weder `.env` noch `COMPOSE_PROFILES`: Dort entkommentieren Sie den Block `cockpit-installer`, ersetzen `<DIGEST>`, legen `COCKPIT_LESER_URL` als Umgebungsvariable des Service an und schreiben `COCKPIT_INSTALLER_URL` in die Datei des Installers (nächster Abschnitt). Noch nicht ausrollen.

#### Coolify: die Datei des Installers

Coolify gibt **jede** Umgebungsvariable des Service an **alle** Container, auch ohne Zeile in der Compose-Datei. Das Cockpit und damit
der Code seiner Module bekämen so den Lizenzschlüssel und den Zugang des Installers. Beide Werte stehen deshalb in einer Datei auf
dem Server, die nur der Installer einbindet. Auf dem Server (per SSH), als `root`:

```bash
install -d -m 700 /opt/cockpit-installer
(umask 077; nano /opt/cockpit-installer/installer.env)
chown -R 100 /opt/cockpit-installer    # uid 100: der Benutzer im Image
chmod 400 /opt/cockpit-installer/installer.env
chmod 500 /opt/cockpit-installer
```

Inhalt der Datei (die zweite Zeile nur mit einer [privaten Modulquelle](#private-modulquelle-mit-lizenzschlüssel)):

```dotenv
COCKPIT_INSTALLER_URL="postgres://cockpit_installer:<erstes passwort>@<postgres-dienst>:5432/<datenbank>"
COCKPIT_LIZENZSCHLUESSEL="<kunde>:<zugang>"
```

Der Block der Vorlage bindet den **Ordner** nur lesend unter `/run/geheim` ein und startet den Installer mit
`node --env-file=/run/geheim/installer.env dist/installer/index.js`. Die Datei muss vor dem Ausrollen da sein, sonst startet er nicht.
`COCKPIT_INSTALLER_URL` und `COCKPIT_LIZENZSCHLUESSEL` dürfen weder als Zeile unter `environment` noch als Variable des Service in
Coolify stehen, auch nicht leer: Ein Wert aus der Umgebung geht der Datei vor. Wer sie dort schon angelegt hatte, löscht sie und rollt
neu aus. Eine geänderte Datei wirkt nach `docker restart <installer-container>`.

**Kontrolle**, für den Container des Cockpits und den des Installers. Der Befehl zeigt nur die Namen, keine Werte:

```bash
docker inspect -f '{{range .Config.Env}}{{index (split . "=") 0}}{{println}}{{end}}' <container>
```

Weder `COCKPIT_LIZENZSCHLUESSEL` noch `COCKPIT_INSTALLER_URL` darf in einer der beiden Listen stehen.

#### Bestehende Coolify-Instanz umstellen

Für Instanzen, bei denen `COCKPIT_INSTALLER_URL` oder `COCKPIT_LIZENZSCHLUESSEL` als Variable des Service angelegt sind.
Die Reihenfolge zählt: Ohne Datei startet der neue Installer nicht, und solange die Compose-Datei eine Variable nennt, legt Coolify
sie wieder an.

1. Die [Datei des Installers](#coolify-die-datei-des-installers) auf dem Server anlegen, mit den bisherigen Werten, samt
   Eigentümer und Modus.
2. In Ihrer Compose-Datei in Coolify beim Dienst `cockpit-installer` die vorhandenen Einträge `command` und `volumes` **durch diese
   ersetzen** (doppelt dürfen sie nicht dastehen; fehlt einer, ergänzen):

   ```yaml
       command: ["node", "--env-file=/run/geheim/installer.env", "dist/installer/index.js"]
       volumes:
         - cockpit-module:/module
         - /opt/cockpit-installer:/run/geheim:ro
   ```

   Dort die Zeilen `COCKPIT_INSTALLER_URL` und `COCKPIT_LIZENZSCHLUESSEL` unter `environment` entfernen, auch bei jedem anderen
   Dienst. Speichern.
3. Erst jetzt die Coolify-Variablen `COCKPIT_INSTALLER_URL` und `COCKPIT_LIZENZSCHLUESSEL` löschen.
4. Ausrollen („Redeploy“).
5. Mit dem `docker inspect` von oben bei beiden Containern nur die Namen kontrollieren und im Log des Installers
   `Installer arbeitet` suchen.
6. **Beide Zugänge erneuern**, denn sie standen vorher in der Umgebung des Cockpits, wo der Code von Modulen sie lesen konnte. In
   dieser Reihenfolge steht der Installer nur Sekunden ohne gültigen Zugang da:
   1. Vom Herausgeber der privaten Quelle einen neuen Lizenzzugang holen. Der alte gilt so lange weiter.
   2. Ein neues Passwort für die Installer-Rolle erzeugen: `openssl rand -hex 24`. Sonderzeichen wie `@` oder `/` machen die Adresse
      unbrauchbar.
   3. Beide neuen Werte in die `installer.env` eintragen, Eigentümer und Modus prüfen (mancher Editor legt die Datei neu an). Der
      laufende Installer liest sie erst beim nächsten Start.
   4. Das Passwort in der Datenbank ändern: `docker exec -it <postgres-container> psql -U postgres -d <datenbank>`, dort
      `\password cockpit_installer` (bei eigenem Rollennamen dieser), beenden mit `\q`.
   5. Sofort `docker restart <installer-container>` und im Log wieder `Installer arbeitet` suchen.
   6. Erst dann den alten Lizenzzugang beim Herausgeber löschen lassen.

   Ohne private Quelle entfallen die Punkte 1 und 6.

### 2. Das SQL für die Rollen erzeugen

```bash
docker compose run --rm --no-deps -T cockpit-installer node dist/cli/index.js installer-sql > installer.sql
```

Der Befehl führt nichts aus. Die Rollennamen nimmt er aus den beiden Adressen.

**In Coolify** nehmen Sie auf dem Server (per SSH) den laufenden Container des Cockpits; seinen Namen zeigt `docker ps`:

```bash
docker exec <cockpit-container> node dist/cli/index.js installer-sql > installer.sql
```

Er kennt die Adresse des Installers nicht und die der Leserolle noch nicht. Bei eigenen Rollennamen geben Sie sie mit, ohne Passwort: `docker exec -e COCKPIT_INSTALLER_URL=postgres://<rolle>@x/x -e COCKPIT_LESER_URL=postgres://<rolle>@x/x <cockpit-container> …`.

Die Ausgabe (gekürzt):

```sql
-- Rollen für den Installer des Cockpits. Als Superuser in der Datenbank des Cockpits ausführen (PostgreSQL 16 oder neuer).
--   \set ON_ERROR_STOP on
--   \prompt 'Passwort für cockpit_installer: ' installer_passwort
--   \prompt 'Passwort für cockpit_leser: ' leser_passwort
--   \i installer.sql
BEGIN;
...
DO $installer$ ... CREATE ROLE, GRANT CREATE und CONNECT auf der Datenbank ... $installer$;

ALTER ROLE "cockpit_installer" WITH LOGIN CREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD :'installer_passwort';
ALTER ROLE "cockpit_leser" WITH LOGIN NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD :'leser_passwort';

COMMIT;
```

### 3. Als Superuser ausführen

```bash
docker compose cp installer.sql <postgres-dienst>:/tmp/installer.sql
docker compose exec <postgres-dienst> psql -U postgres -d <datenbank>
```

**In Coolify**, auf dem Server:

```bash
docker cp installer.sql <postgres-container>:/tmp/installer.sql
docker exec -it <postgres-container> psql -U postgres -d <datenbank>
```

In `psql`, die Passwörter aus Schritt 1 eingeben, wenn danach gefragt wird:

```
\set ON_ERROR_STOP on
\prompt 'Passwort für cockpit_installer: ' installer_passwort
\prompt 'Passwort für cockpit_leser: ' leser_passwort
\i /tmp/installer.sql
\q
```

### 4. Starten

```bash
docker compose up -d
```

`up` startet `cockpit` neu (er bekommt `COCKPIT_LESER_URL`) und dann `cockpit-installer`.

**In Coolify** rollen Sie den Service neu aus („Redeploy“). Erst damit gelten die geänderte Compose-Datei
und die neuen Variablen; `cockpit-migrieren` läuft von selbst mit.

### 5. Prüfen

```bash
docker compose logs cockpit-installer
```

In Coolify zeigt es der Reiter „Logs“ des Dienstes oder auf dem Server `docker logs <installer-container>`.

Eine Zeile mit `"msg":"Installer arbeitet"` heißt: Rechte geprüft, Sperre erhalten. Er meldet sich danach laufend in der Datenbank (`SELECT * FROM cockpit.installer;`, `gemeldet_am` ist jünger als eine Minute). Steht stattdessen `INSTALLER STARTET NICHT` da, nennt die Zeile darunter den Grund:

| Meldung | Abhilfe |
| --- | --- |
| `… ist nicht gesetzt` | die Variable in der `.env` ergänzen, in Coolify `COCKPIT_INSTALLER_URL` in der `installer.env`, die übrigen als Variable des Service |
| `installer.env: not found` (Coolify) | die [Datei des Installers](#coolify-die-datei-des-installers) fehlt, oder Eigentümer oder Modus stimmen nicht: anlegen bzw. `chown -R 100 /opt/cockpit-installer`, Datei `chmod 400`, Ordner `chmod 500` |
| Migration ausstehend (Exit 3) | `migrieren` ausführen |
| der Rolle fehlt `CREATEROLE` oder `CREATE` | Schritt 2 und 3 wiederholen |
| Rolle ist Superuser | in `COCKPIT_INSTALLER_URL` die Rolle aus Schritt 2 eintragen, nie den Superuser |

**Ein installiertes Modul zeigt „Dieses Modul ist gerade nicht verfügbar.“**, obwohl die Installation gelang: Dann fehlt meist `COCKPIT_LESER_URL` beim Dienst `cockpit` (der Installer allein genügt nicht). Den Grund nennt das Log des Cockpits bei jedem Öffnen der Seite (`docker compose logs cockpit`):

| `grund` im Log | Abhilfe |
| --- | --- |
| `keine Leserolle eingerichtet (COCKPIT_LESER_URL)` | die Zeile unter `cockpit` → `environment` und der Wert in der `.env`, dann `docker compose up -d cockpit`, in Coolify neu ausrollen |
| `password authentication failed for user "cockpit_leser"` | Passwort in der Adresse und in der Datenbank gleichziehen: Schritt 2 und 3 wiederholen |

Eine Installation wartet bei „Rückfrage“, bis ein Agent sie freigibt, der `?art=modul-installieren` abholt: Gibt es auf der Instanz keinen solchen Agenten, stellen Sie den Freigabemodus für Module unter Verwaltung → Updates auf „Direkt installieren“.

Läuft schon ein zweiter Installer auf derselben Datenbank, wartet dieser still und meldet sich nicht; es arbeitet immer nur einer. Ist GitHub nicht erreichbar, endet eine Prüfung als abgelehnt mit „später erneut versuchen“; eine schon bestätigte Installation versucht er bis zu 30 Minuten lang weiter und gibt sie dann als „abgebrochen, bitte neu beantragen“ zurück.

### 6. Agenten der Module einrichten

Nach der Installation eines Moduls zeigt **Verwaltung → Module → Einrichten** je Agent Vorlagen, Token und Stand
([Agenten einrichten](../admin/module.md#agenten-einrichten-copi-261)). Auf dem Server ist nur noch etwas zu tun, wenn der Agent in die
Datenbank schreibt: Das Passwort seiner Rolle setzt `agent-zugang <kennung>` im Container des Installers
([Befehle](befehle.md)). Bei einem Fachmodul brauchen Sie für das Token die Freigabe „Lesen und entscheiden“ des Betriebs-Admins.

### 7. Neue Versionen der Module

Der Installer fragt je Modul, das als Paket installiert und eingeschaltet ist, alle 6 Stunden bei GitHub nach den Tags des Repos, aus
dem es kam: eine Anfrage an `api.github.com`, ohne Token und ohne Angaben zur Instanz. Module aus Agent-Blueprints und von Hand
eingespielte Module fragt er nie ab. Scheitert die Anfrage, bleiben die zuletzt gefundene Version und der Zeitpunkt der letzten
gelungenen Prüfung stehen, und er versucht es nach einer Stunde wieder. Ein offener Antrag und eine offene Prüfung gehen immer vor.

Bei Modulen aus der [privaten Modulquelle](#private-modulquelle-mit-lizenzschlüssel) fragt er dort, mit dem Lizenzschlüssel.

Eine neue Version meldet das Cockpit innerhalb einer Minute als „Modul-Update verfügbar“, je Modul und Version einmal, an Konten mit
dem Recht, Module zu installieren. Installiert wird sie nicht von selbst.

Den Stand und den Grund eines Fehlers zeigt `SELECT * FROM cockpit.modul_quelle_stand;`:

| `fehler` | Bedeutung |
| --- | --- |
| `GitHub ist nicht erreichbar …` | Netz oder GitHub gestört; der nächste Versuch folgt |
| `GitHub begrenzt gerade die Zahl der Anfragen. …` | ohne Anmeldung sind 60 Anfragen je Stunde und Adresse erlaubt |
| `Das Repo … wurde nicht gefunden oder nicht öffentlich.` | das Repo wurde gelöscht oder auf privat gestellt |
| `Die Antwort von GitHub ist zu groß.` | mehr als 1 MB, das Repo hat zu viele Tags mit `v` |
| `Die private Quelle ist nicht erreichbar …` | Netz oder Server gestört; der nächste Versuch folgt |
| `Das Modul ist mit diesem Lizenzschlüssel nicht erreichbar. …` | Schlüssel abgelaufen oder gesperrt, oder das Repo ist weg |
| `Für Module aus privaten Quellen fehlt der Lizenzschlüssel …` | `COCKPIT_PRIVATE_QUELLE` und `COCKPIT_LIZENZSCHLUESSEL` fehlen beim Installer |

### Update und Rückweg

Führt [`cockpit-aktualisieren.sh`](../../installation.md#was-das-skript-tut) die Updates auf Ihrem Server aus, tragen Sie nach dem Einrichten
des Installers `INSTALLER_DIENST=cockpit-installer` in `/etc/cockpit-aktualisieren.conf` ein, und nehmen Sie den Wert wieder heraus, wenn Sie
ihn entfernen. Vorher arbeitet das Skript nicht: Sonst träfe ein laufender Installer auf die neue Datenbank.

**Vor einem Rückweg auf eine Version vor 2.10** widerrufen Sie die Token, die `api-token-auflisten` mit „nur Modul …“ zeigt: Das ältere
Image kennt die Bindung nicht, und sie gälten dort für alle Module.

**Module mit `domains_aus`** machen den Rückweg auf 2.9.0 zu: Ist eines aktiv, antwortet das ältere Image auf den meisten
Modulseiten mit einem Fehler, sein Installer ruht, und 2.10 installiert keine ältere Paketversion. Zurück geht es nur mit der
Datenbanksicherung von vor dem Modul-Update, sonst nach vorn mit einer Korrektur. Legen Sie unmittelbar vor dem ersten
solchen Modul-Update eine [Sicherung](sicherung.md) an ([Rückweg](../../installation.md#9-rückweg)).

**Module ohne `ansicht`** (ab 2.13) machen den Rückweg auf 2.12.0 zu: Ist eines installiert, fallen im älteren Image alle Modulseiten
aus. Zurück geht es nur mit der Datenbanksicherung von vor der Installation, sonst nach vorn mit einer Korrektur. Legen Sie unmittelbar
vor der ersten Installation eines solchen Moduls eine [Sicherung](sicherung.md) an. Code von Modulen aus der privaten Quelle lädt 2.12.0
nicht; deklarierte Seiten bleiben ([Rückweg](../../installation.md#9-rückweg)).

Der Installer läuft immer mit demselben Image wie das Cockpit: bei jedem Update und jedem Rückweg beide auf denselben Digest, und der Installer wird vorher angehalten (`docker compose stop cockpit-installer`, in Coolify `docker stop <installer-container>`), weil ein laufender Schritt nicht unterbrochen wird ([Update](../../installation.md#8-update)). Er prüft das selbst: Ist die Datenbank neuer als sein Image oder meldet das Cockpit eine andere Version, nimmt er keine Arbeit an, meldet sich nicht mehr und schreibt `"msg":"Installer angehalten: …"` mit dem Grund ins Log. Sobald beide wieder passen, arbeitet er weiter.

Wartet er auf einen anderen Installer, steht einmal `Installer wartet: ein anderer arbeitet` mit dessen Datenbankrolle im Log. Gesperrt wird die leere Tabelle `cockpit.installer_sperre` mit dem Zugang des Cockpits (`DATABASE_URL`); die Rollen der Module haben kein Recht an ihr. Die [Sicherung](sicherung.md) mit `pg_dump` läuft trotzdem, ein `VACUUM` oder `ANALYZE` über die ganze Datenbank wartet dagegen an dieser Tabelle, solange der Installer läuft: Lassen Sie sie mit `--skip-locked` aus oder halten Sie den Installer dafür an.

Eine Prüfung, die länger als 30 Minuten offen war (etwa weil der Installer nicht lief), schließt er als abgelehnt: „bitte erneut prüfen“.

### Wieder entfernen

1. Die Zeile `COMPOSE_PROFILES` (oder `installer` darin) und `COCKPIT_INSTALLER_URL` aus der `.env` nehmen. In Coolify den Block wieder auskommentieren und `/opt/cockpit-installer` auf dem Server löschen; der Lizenzschlüssel darin geht damit verloren, bewahren Sie ihn vorher auf.
2. `docker compose --profile installer rm -s -f cockpit-installer`
   In Coolify stattdessen neu ausrollen; bleibt der Container stehen, `docker rm -f <installer-container>`.
3. Die Rolle stilllegen, als Superuser: `ALTER ROLE cockpit_installer NOLOGIN PASSWORD NULL;`

**`COCKPIT_LESER_URL` und `cockpit_leser` bleiben, solange installierte Module da sind**: Ohne sie sind diese Module nicht lesbar. Schemata und Daten der Module bleiben in jedem Fall stehen. Erneut einrichten geht mit Schritt 1 bis 4.
