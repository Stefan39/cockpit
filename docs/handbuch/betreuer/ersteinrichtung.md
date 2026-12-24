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

Voraussetzungen: PostgreSQL 16 oder neuer, ein Superuser dieser Datenbank (einmalig, für die Rollen), Zugriff vom Server auf `api.github.com` und `codeload.github.com` über HTTPS. Das Cockpit ist auf dem Stand des Images (`migrieren`).

### 1. Passwörter und Adressen in die `.env`

Zweimal `openssl rand -hex 24` (nur Buchstaben und Ziffern, denn die Passwörter stehen in einer Adresse), dann in die `.env` neben der `compose.yaml`:

```dotenv
COCKPIT_INSTALLER_URL=postgres://cockpit_installer:<erstes passwort>@<postgres-dienst>:5432/<datenbank>
COCKPIT_LESER_URL=postgres://cockpit_leser:<zweites passwort>@<postgres-dienst>:5432/<datenbank>
COMPOSE_PROFILES=installer
```

**Zwei Instanzen auf demselben PostgreSQL-Server brauchen eigene Rollennamen**, etwa `cockpit_installer_kunde_a` und `cockpit_leser_kunde_a`: Rollen gelten für den ganzen Server, und `installer-sql` setzt das Passwort jedes Mal neu. Auch die Rollen der Module (`<schema>_modul`) gelten serverweit; dasselbe Schema lässt sich deshalb nur in einer der Instanzen installieren.

Ist schon ein `COMPOSE_PROFILES` gesetzt, hängen Sie `installer` mit Komma an. Im Coolify-Service gibt es die Zeile nicht: Dort entkommentieren Sie den Block `cockpit-installer` in `compose.coolify.yaml`, ersetzen `<DIGEST>` und legen beide Variablen als Umgebungsvariablen des Service an.

### 2. Das SQL für die Rollen erzeugen

```bash
docker compose run --rm --no-deps -T cockpit-installer node dist/cli/index.js installer-sql > installer.sql
```

Der Befehl führt nichts aus. Die Rollennamen nimmt er aus den beiden Adressen. In Coolify führen Sie `node dist/cli/index.js installer-sql` im Terminal des Containers `cockpit` aus; bei eigenen Rollennamen mit vorangestelltem `COCKPIT_INSTALLER_URL=postgres://<rolle>@x/x`. Die Ausgabe (gekürzt):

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

### 5. Prüfen

```bash
docker compose logs cockpit-installer
```

Eine Zeile mit `"msg":"Installer arbeitet"` heißt: Rechte geprüft, Sperre erhalten. Er meldet sich danach laufend in der Datenbank (`SELECT * FROM cockpit.installer;`, `gemeldet_am` ist jünger als eine Minute). Steht stattdessen `INSTALLER STARTET NICHT` da, nennt die Zeile darunter den Grund:

| Meldung | Abhilfe |
| --- | --- |
| `… ist nicht gesetzt` | die Variable in der `.env` ergänzen |
| Migration ausstehend (Exit 3) | `migrieren` ausführen |
| der Rolle fehlt `CREATEROLE` oder `CREATE` | Schritt 2 und 3 wiederholen |
| Rolle ist Superuser | in `COCKPIT_INSTALLER_URL` die Rolle aus Schritt 2 eintragen, nie den Superuser |

Eine Installation wartet bei „Rückfrage“, bis ein Agent sie freigibt, der `?art=modul-installieren` abholt: Gibt es auf der Instanz keinen solchen Agenten, stellen Sie den Freigabemodus für Module unter Verwaltung → Updates auf „Direkt installieren“.

Läuft schon ein zweiter Installer auf derselben Datenbank, wartet dieser still und meldet sich nicht; es arbeitet immer nur einer. Ist GitHub nicht erreichbar, endet eine Prüfung als abgelehnt mit „später erneut versuchen“; eine schon bestätigte Installation versucht er bis zu 30 Minuten lang weiter und gibt sie dann als „abgebrochen, bitte neu beantragen“ zurück.

### Update und Rückweg

Der Installer läuft immer mit demselben Image wie das Cockpit: bei jedem Update und jedem Rückweg beide auf denselben Digest, und der Installer wird vorher angehalten (`docker compose stop cockpit-installer`), weil ein laufender Schritt nicht unterbrochen wird ([Update](../../installation.md#8-update-solange-es-cockpit-update-noch-nicht-gibt)). Er prüft das selbst: Ist die Datenbank neuer als sein Image oder meldet das Cockpit eine andere Version, nimmt er keine Arbeit an, meldet sich nicht mehr und schreibt `"msg":"Installer angehalten: …"` mit dem Grund ins Log. Sobald beide wieder passen, arbeitet er weiter.

Wartet er auf einen anderen Installer, steht einmal `Installer wartet: ein anderer arbeitet` mit dessen Datenbankrolle im Log. Gesperrt wird die leere Tabelle `cockpit.installer_sperre` mit dem Zugang des Cockpits (`DATABASE_URL`); die Rollen der Module haben kein Recht an ihr. `pg_dump` läuft trotzdem, ein `VACUUM` oder `ANALYZE` über die ganze Datenbank wartet dagegen an dieser Tabelle, solange der Installer läuft: Lassen Sie sie mit `--skip-locked` aus oder halten Sie den Installer dafür an.

Eine Prüfung, die länger als 30 Minuten offen war (etwa weil der Installer nicht lief), schließt er als abgelehnt: „bitte erneut prüfen“.

### Wieder entfernen

1. Die Zeile `COMPOSE_PROFILES` (oder `installer` darin) und `COCKPIT_INSTALLER_URL` aus der `.env` nehmen, in Coolify den Block wieder auskommentieren.
2. `docker compose --profile installer rm -s -f cockpit-installer`
3. Die Rolle stilllegen, als Superuser: `ALTER ROLE cockpit_installer NOLOGIN PASSWORD NULL;`

**`COCKPIT_LESER_URL` und `cockpit_leser` bleiben, solange installierte Module da sind**: Ohne sie sind diese Module nicht lesbar. Schemata und Daten der Module bleiben in jedem Fall stehen. Erneut einrichten geht mit Schritt 1 bis 4.
