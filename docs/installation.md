# Das Cockpit auf eine Kundeninstanz bringen

Diese Anleitung reicht aus, um das Cockpit ohne Blick in den Code auf einem Kundenserver aufzusetzen, zu
aktualisieren und im Notfall zurückzunehmen. Sie gehört zu Phase 3 des Playbooks „neuen Kundenserver aufsetzen“;
dort steht, wie der Server bis dahin entsteht.

Alles hier macht ein Mensch am Server; freigegebene Updates kann danach ein Skript oder der Admin-Agent ausführen
([Schritt 8](#8-update)). **Das Cockpit selbst kann nichts davon**: Es hat weder Docker-Socket noch SSH noch Zugang zu GHCR, und es aktualisiert sich
nicht selbst (Architektur-Vorschlag Abschnitt 4 und 13.1). Ein Update ist dort ein Antrag, keine Handlung.

Laufen die Agenten schon als Coolify-Service (mit Traefik statt eigenem Caddy), steht der Compose-Entwurf in
`docker/compose.coolify.yaml`.

## Voraussetzungen

- Der Server steht nach Playbook: `/opt/<kuerzel>/` mit `compose.yaml` und `.env`, Benutzer `deploy` (sudo,
  Docker-Gruppe), Docker mit Compose-Plugin, die Netze `frontend` und `backend`, PostgreSQL als interner Dienst
  ohne offenen Port, Caddy als einziger Dienst mit 80/443.
- **Domain und DNS stehen.** Entweder die Domain des Kunden oder `<kuerzel>.example.com`, mit A/AAAA auf den
  Server. Caddy holt das Zertifikat selbst. Die Domain steht mit der Anlage fest: Ein Wechsel ist eine Migration,
  keine Einstellung (Abschnitt 13.3), weil Sitzungs-Cookies und später die Push-Abos am Ursprung hängen.
- **Mail:** ein eigenes App-Passwort dieser Instanz auf mailcow, nicht das Passwort eines Postfachs.
- **Ein Release existiert:** Version und Digest stehen im GitHub-Release (siehe Handbuch, „Release“). Der Digest gilt für
  amd64 und arm64 (seit COPI-86); ältere Releases gibt es nur für amd64.

## 1. Image prüfen

Das Image `ghcr.io/stefan39/cockpit` ist öffentlich (seit 17.11.2026, COPI-204): Kein Server braucht ein Token oder
`docker login`. Probe mit dem Digest aus dem Release:

```bash
docker pull ghcr.io/stefan39/cockpit@<DIGEST>
```

Ziehen immer per Digest, nie per Tag: Der Digest aus dem Release ist die Angabe, die die Versions-Wache vergleicht.

## 2. Datenbank: eigene Rolle, eigenes Schema

Das Cockpit bekommt keinen eigenen Datenbankdienst, sondern ein eigenes Schema `cockpit` in der vorhandenen
PostgreSQL (Abschnitt 2). Es bekommt aber eine **eigene Rolle** mit eigenem Passwort: Sie ist die Grenze, an der
sich später auch die engeren Rechte des Admin-Agenten festmachen lassen.

```bash
# <postgres-dienst> ist der Dienst aus der compose.yaml des Servers, <datenbank> die Datenbank der Instanz.
docker compose exec -T <postgres-dienst> psql -U postgres -v ON_ERROR_STOP=1 -d <datenbank> <<'SQL'
CREATE ROLE cockpit LOGIN PASSWORD '<passwort>';
CREATE SCHEMA IF NOT EXISTS cockpit AUTHORIZATION cockpit;
SQL
```

Das Schema legt hier die Verwaltung an, nicht das Cockpit: So braucht die Rolle `cockpit` kein Recht, in der
Datenbank weitere Schemas anzulegen. Alles Weitere macht `migrieren` (Schritt 5) in ihrem eigenen Schema. Ein
`GRANT CREATE ON DATABASE` ist **nicht** nötig: Seit v0.3.0 legt `migrieren` das Schema nur an, wenn es fehlt
(COPI-66). v0.2.0 brach bei genau diesen Rechten mit `permission denied for database` ab.

**Welche Datenbank?** Die der Instanz, in der auch die fachlichen Tabellen liegen. Die Modulseiten (E5) sind
SQL-Views im Schema `cockpit` und können nur lesen, was in **derselben** Datenbank steht. Liegt n8n in einer
eigenen Datenbank, ist das nicht die richtige. Das Playbook benennt die Datenbank bisher nicht ausdrücklich — im
Zweifel vor der Anlage klären, denn ein späterer Wechsel ist eine Migration.

## 3. Werte für die `.env`

Der Dienstblock liest diese Werte aus der `.env` neben der `compose.yaml`:

| Variable | Wert |
| --- | --- |
| `COCKPIT_IMAGE_DIGEST` | `sha256:…` aus dem GitHub-Release, ohne Anführungszeichen und genau einmal. Welches Image läuft, steht nur hier: Beide `image:`-Zeilen und die Selbstmeldung lesen diesen Wert ([ADR 0001](adr/0001-digest-aus-der-umgebung.md)) |
| `COCKPIT_DATABASE_URL` | `postgres://cockpit:<passwort>@<postgres-dienst>:5432/<datenbank>` |
| `COCKPIT_AUTH_SECRET` | `openssl rand -base64 32`, je Instanz eigen. Ein Wechsel entwertet alle Sitzungen |
| `COCKPIT_SMTP_HOST`, `COCKPIT_SMTP_PORT` | mailcow der Instanz; `587` spricht STARTTLS, `465` TLS von Anfang an |
| `COCKPIT_SMTP_USER`, `COCKPIT_SMTP_PASS` | das App-Passwort dieser Instanz |
| `COCKPIT_SMTP_FROM` | Absenderadresse. Ein Anzeigename wird verworfen (Abschnitt 7) |
| `COCKPIT_KOORDINATOR_URL` | Webhook des Koordinator-Workflows in n8n, etwa `http://n8n:5678/webhook/koordinator` (COPI-54) |
| `COCKPIT_KOORDINATOR_SECRET` | `openssl rand -base64 32`, je Instanz eigen; dasselbe Geheimnis prüft der Workflow. Mit der URL zusammen oder gar nicht |
| `COCKPIT_PIPELINE_SECRET` | nur auf Stefans eigener Instanz (Entwicklungspipeline, COPI-145): `openssl rand -base64 32`, dasselbe Geheimnis bekommt der Runner. Ohne Wert nimmt `/pipeline` nichts an |
| `COCKPIT_AUTO_MERGE_SPERRLISTE` | optional, nur mit Entwicklungspipeline: kommagetrennte Repos (`owner/name`), für die `auto_merge` nie erlaubt ist (Standard: leer) |
| `COCKPIT_PIPELINE_PAUSCHALE_FREIGABE_MIN`, `COCKPIT_PIPELINE_PAUSCHALE_ESKALATION_MIN` | optional, nur mit Entwicklungspipeline: Minuten je Freigabe (Standard 5) und je Eskalation (Standard 15) in der Kalkulation; ganze Zahlen 0 bis 240, sonst Standard |
| `COCKPIT_KOORDINATOR_FRIST` | optional, Sekunden bis „Der Assistent antwortet gerade nicht" (Standard 120) |
| `COCKPIT_CHAT_TAGESLIMIT` | optional, Nachrichten an den Assistenten je Konto und Tag (Standard 50) |
| `COCKPIT_CHAT_MAIL_NACH_MINUTEN` | optional, Minuten bis eine dringende, ungelesene Nachricht per E-Mail gemeldet wird (Standard 15; braucht SMTP) |
| `COCKPIT_WARTUNGSFENSTER` | optional, `di 07-09` (Standard: Kundeninstanzen behalten den Dienstag 07:00–09:00) oder `jederzeit` (automatische Image-Updates ohne Fenster und ohne Tagesgrenze, nur wo Stefan es für die Instanz entschieden hat, COPI-235). Jeder andere Wert verhindert den Start, auch einer mit Leerzeichen am Rand. Der Dienstblock in `docker/compose.fragment.yaml` reicht die Variable nicht von selbst an den Container weiter: Wer `jederzeit` will, ergänzt `COCKPIT_WARTUNGSFENSTER: "${COCKPIT_WARTUNGSFENSTER}"` im `environment`-Block der lokalen `compose.yaml`, sonst gilt weiter der Dienstag |
| `COCKPIT_VAPID_PUBLIC_KEY`, `COCKPIT_VAPID_PRIVATE_KEY` | Web Push: `docker compose run --rm cockpit node dist/cli/index.js vapid-erzeugen`, je Instanz eigen, ins Zugangsdatenblatt. Beide oder keins. Ein neues Paar entwertet alle Abos |
| `COCKPIT_VAPID_KONTAKT` | optional, `mailto:` oder `https:` für die Push-Dienste (ohne Angabe die Adresse des Cockpits) |
| `COCKPIT_INSTALLER_URL`, `COCKPIT_LESER_URL` | optional, nur mit dem Installer für Module, siehe [„Installer einrichten“](handbuch/betreuer/ersteinrichtung.md#installer-einrichten-freiwillig). Ohne sie ändert sich nichts |
| `COCKPIT_FREMDER_CODE` | optional: fremde Repos (`besitzer/repo`, mit Komma), deren Module eigenen Code mitbringen dürfen, für `cockpit` und `cockpit-installer`, siehe [Module mit Code](modul-manifest.md#module-mit-code). In anderer Form starten beide nicht |
| `COCKPIT_MODULVERZEICHNIS` | steht fest als `/module` in der Vorlage, nicht in der `.env`: der Ordner im Volume `cockpit-module`, aus dem das Cockpit den [Code von Modulen](modul-code.md#laden-und-aufseher) lädt. Fehlt die Zeile (ältere Compose-Dateien), läuft das Cockpit wie bisher, ohne Modulcode |
| `COCKPIT_CODE_AUS` | optional: `ja` startet das Cockpit, ohne Modulcode zu laden, etwa bei einer Störung. Jeder andere Wert gilt als nicht gesetzt |
| `COCKPIT_SCHLUESSEL` | optional, 32 Byte base64 (`openssl rand -base64 32`): Schlüssel für die Geheimnisse der Kanäle (Slack, Telegram); ohne ihn sind beide nicht wählbar |

Ohne `SMTP_HOST` und `SMTP_FROM` startet das Cockpit zwar, registriert die Einladungsroute aber nicht — der
Betriebs-Admin käme dann nicht an seinen Zugang.

### SMTP nur mit TLS — kein interner Relay ohne Verschlüsselung

Das Cockpit schickt keine Mail über eine offene Verbindung (Abschnitt 7): Auf `465` spricht es TLS von Anfang an,
auf **jedem anderen Port** verlangt es STARTTLS (`requireTLS`). Das gilt auch ohne `COCKPIT_SMTP_USER`. Ein
interner Weiterleitungs-Relay, der kein Server-TLS anbietet (etwa das Relay-Muster, das FEWOTEST-36 für n8n gebaut
hat), ist deshalb **kein gültiger `COCKPIT_SMTP_HOST`**. Die Verbindung bricht dann mit
`502 5.5.1 Error: command not implemented` ab, sobald das Cockpit `STARTTLS` sendet. Den Schalter gibt es bewusst
nicht. Stattdessen:

- `COCKPIT_SMTP_HOST` direkt auf mailcow (`587`, STARTTLS) mit dem App-Passwort dieser Instanz — so auf FEWOTEST
  (COPI-67), oder
- ein Relay, der selbst mindestens STARTTLS anbietet.

**Mehrere Netze und eine SMTP-Firewall-Ausnahme:** Hängt der Cockpit-Dienst in mehreren Docker-Netzen (Fragment:
`frontend` und `backend`; mit eigenem Mail-Netz drei), bekommt er den Default-Gateway aus **irgendeinem** davon.
Weder die Reihenfolge in der `compose.yaml` noch `networks.<name>.priority` haben das auf FEWOTEST beeinflusst
(Docker 29.8, Compose v5.5.1). Ausgehender SMTP läuft dann womöglich über das falsche Netz, an einer host-seitigen
Firewall-Ausnahme für das Mail-Netz vorbei, und die Mail geht nicht raus. Prüfen:

```bash
docker compose exec cockpit ip route   # welches Netz trägt "default via"?
```

Zeigt der Default-Gateway nicht ins Mail-Netz, braucht der Dienst eine eigene Route zum SMTP-Ziel über das
Mail-Netz. Der Container kann sie nicht selbst setzen (kein `NET_ADMIN`, Docker-Standard), also setzt sie der Host
in seinem Netz-Namespace — und zwar nach **jedem** Start des Containers neu, denn sie geht mit ihm verloren. Vorlage
ist der systemd-Wächter auf FEWOTEST (`/usr/local/sbin/fewotest-cockpit-route.sh`, FEWOTEST-69).

Die Adresse des Betriebs-Admins gehört ins Zugangsdatenblatt. Das Cockpit liest sie noch nicht; eingeladen wird
er in Phase 6 über die Oberfläche oder das Server-Kommando (`einladung`). Das VAPID-Schlüsselpaar für Web Push
(COPI-59) erzeugt `vapid-erzeugen`; ohne es startet das Cockpit, aber ohne Push.

## 4. Dienst und Routing einsetzen

1. Den Block aus [`docker/compose.fragment.yaml`](../docker/compose.fragment.yaml) in `/opt/<kuerzel>/compose.yaml`
   übernehmen und die Platzhalter `<KUERZEL>` und `<INSTANZNAME>` ersetzen. Die `image:`-Zeilen bleiben, wie sie sind: Der Digest
   steht als `COCKPIT_IMAGE_DIGEST` in der `.env` (Schritt 3). Nie ein bewegliches Tag und nie einen Digest fest in die Compose-Datei
   eintragen. Der Abschnitt `volumes:` am Ende der Vorlage gehört auf die oberste Ebene der Datei; gibt es
   ihn dort schon, kommt nur die Zeile `cockpit-module:` dazu.
2. Den Site-Block aus [`docker/Caddyfile.fragment`](../docker/Caddyfile.fragment) in die Caddy-Konfiguration des
   Servers übernehmen. `COCKPIT_DOMAIN` muss in **Caddys** Umgebung stehen, sonst löst `{$COCKPIT_DOMAIN}` nicht
   auf. `/webhook/*` bleibt bei n8n und muss erreichbar bleiben; die IP-Beschränkung für `/n8n/*` bleibt in der
   servereigenen Konfiguration.
3. Prüfen, ohne etwas zu starten:

   ```bash
   docker compose config
   ```

Der Dienst `cockpit-installer` im Block ist freiwillig und startet nur mit `COMPOSE_PROFILES=installer` in der `.env`:
[Installer einrichten](handbuch/betreuer/ersteinrichtung.md#installer-einrichten-freiwillig), erst nach Schritt 5.

## 5. Schema anlegen und starten

```bash
docker compose pull cockpit
docker compose run --rm cockpit node dist/cli/index.js migrieren
docker compose up -d cockpit
docker compose run --rm cockpit node dist/cli/index.js migrieren --status
```

Bei einer neuen Instanz gibt es den Installer noch nicht; später gehört er bei jedem Image-Wechsel dazu (Schritt 8).

`run --rm`, nicht `exec`: Das Cockpit **startet ohne Schema nicht** (Exit 3, mit Meldung), es gäbe also keinen
laufenden Container. `migrieren` ist beliebig oft wiederholbar; ist die Datenbank auf dem Stand, tut es nichts.
Der letzte Aufruf darf nichts „ausstehend“ mehr zeigen. Mehr dazu im Handbuch, „Schema und Migrationen“.

## 6. Erster Zugang

```bash
docker compose logs cockpit
```

Im Log steht ein abgegrenzter Block mit dem Erststart-Token. Der Link `https://<domain>/erststart/<token>` gilt
24 Stunden, lässt sich einmal einlösen und verfällt, sobald ein Benutzer existiert; ein Neustart entwertet ihn
und gibt ein neues Token aus. Gespeichert wird nur sein Hash — ein fertiges Passwort gibt das Cockpit nie aus.

Der Zugang, der so entsteht, ist der **Betreuer** (Stefan), nicht der des Betriebs-Admins. Direkt danach verlangt
das Cockpit einen zweiten Faktor (Passkey oder TOTP). Das Token gehört wie das Datenbankpasswort ins
Zugangsdatenblatt. Der Betriebs-Admin bekommt seinen Zugang später per Einladung, die drei Stunden gilt.
Nach dem zweiten Faktor öffnet sich der [Ersteinrichtungs-Assistent](handbuch/betreuer/ersteinrichtung.md): Er bestätigt die Domain und prüft den Mailversand mit einer Testmail.

## 7. Prüfungen

| Prüfung | Erwartung |
| --- | --- |
| `curl -fsS https://<domain>/gesund` | antwortet |
| `https://<domain>/` im Browser | Anmeldeseite, ohne Hinweis auf den Erststart |
| `curl -i https://<domain>/webhook/<pfad>` | Antwort von n8n, **nicht** die Anmeldeseite des Cockpits |
| `sudo reboot`, danach `docker compose ps` und `/gesund` | alle Dienste laufen wieder, das Cockpit antwortet |
| Verwaltung → Updates als Betreuer | zeigt Version und laufenden Digest, beide wie im Release |

Die letzte Zeile ist die Selbstmeldung: Beim Start schreibt das Cockpit Version (aus dem Image) und Digest (aus
der Umgebung) nach `cockpit.instanz`. Stimmen sie nicht mit dem Release überein, stimmt der Digest in der `.env`
nicht, oder eine Stelle der Compose-Datei liest ihn nicht von dort. Version und Digest gehören ins Kundenregister.

### Chat, Koordinator und Push (E4)

Den ganzen Weg einer Frage, den Webhook und seine Signatur beschreibt [`koordinator-api.md`](koordinator-api.md).

1. Zwei Zugänge anlegen — die Tokens erscheinen einmal und gehören ins Zugangsdatenblatt bzw. als Credential in n8n:

   ```bash
   docker compose exec cockpit node dist/cli/index.js api-token-erzeugen --name koordinator \
     --scope chat_antworten --scope zustand_lesen
   docker compose exec cockpit node dist/cli/index.js api-token-erzeugen --name budget-wache --scope zustand_lesen
   ```

2. Im Koordinator-Workflow von n8n: Webhook unter der Adresse aus `COCKPIT_KOORDINATOR_URL`, Signatur und Frische
   prüfen, sofort quittieren, antworten über `POST /intern/chat/antwort` mit dem Token `koordinator`. Die n8n-Instanz
   braucht dafür `NODE_FUNCTION_ALLOW_BUILTIN=crypto` in ihrer Umgebung, sonst scheitert die Signaturprüfung im
   Code-Knoten zur Laufzeit (COPI-70).
3. Prüfen:

| Prüfung | Erwartung |
| --- | --- |
| Im Chat eine Frage an den Assistenten schicken | Antwort erscheint ohne Neuladen; im Log keine Warnung „Koordinator nicht erreicht" |
| Webhook ohne Signatur aufrufen: `curl -i -X POST <COCKPIT_KOORDINATOR_URL>` | `401` vom Workflow, kein Agentenlauf |
| Mein Konto → Benachrichtigungen, auf Android und iPhone (dort erst nach „Zum Home-Bildschirm") einschalten, dann eine Frage stellen | Push „Neue Antwort des Assistenten", ohne Text; der Klick öffnet den Chat |
| Eine dringende Antwort ungelesen lassen | nach `COCKPIT_CHAT_MAIL_NACH_MINUTEN` (Standard 15) eine E-Mail ohne Inhalt, höchstens eine je Stunde |
| `curl -H "Authorization: Bearer <budget-wache>" https://<domain>/intern/chat/verbrauch` | Summen je Tag, keine Kennungen |

Den Nachweis auf echten Geräten für die erste Instanz führt FEWOTEST-69.

## 8. Update

Ein Update beginnt im Cockpit: Der Betreuer drückt unter Verwaltung → Updates auf „Update installieren“, das ist ein **Antrag**. Ist er
freigegeben, führt ihn jemand außerhalb des Cockpits aus. Dafür gibt es drei Wege, **je Instanz genau einen**:

| Wer führt aus | Für wen |
| --- | --- |
| [`docker/cockpit-aktualisieren.sh`](../docker/cockpit-aktualisieren.sh), ein Skript auf dem Server | Server mit Docker Compose ohne Admin-Agenten |
| Admin-Agent mit `cockpit-update` ([Agenten-API](agenten-api.md#der-ablauf-eines-updates-cockpit-update)) | Instanzen, die ein Agent betreut, auch in Coolify |
| ein Mensch, [von Hand](#von-hand) | immer möglich |

**Skript und Agent nie für dieselbe Instanz:** Beide nähmen denselben Antrag. Das Skript kennt nur Docker Compose, nicht Coolify.

**Wer gibt frei?** Im Modus „Rückfrage“ (Standard) wartet ein Antrag, bis ihn jemand außerhalb des Cockpits über die Agenten-API
freigibt; das Skript kann das nicht und tut bis dahin nichts. Ohne Agenten passt deshalb **„Direkt installieren“**
(Verwaltung → Updates, [ADR 0002](adr/0002-freigabe-direkt.md)): Dort ist die Bestätigung im Cockpit die Freigabe. Den Knopf gibt es
nur, wenn eine [Versions-Wache](agenten-api.md#die-versions-wache) das Ziel meldet. Ein von Hand gewählter Stand („Bestimmten Stand
wählen“) bleibt immer bei der Rückfrage; ohne Agenten spielen Sie ihn von Hand ein.

### Was das Skript tut

cron startet es alle zwei Minuten als root. Liegt ein freigegebener Antrag vor, prüft es Form und Version, meldet „läuft“, prüft den freien
Platz, sichert die Datenbank, lädt das Image, hält den Installer an, trägt den Digest in die `.env` ein, migriert und startet das
Cockpit. Erfolg heißt: Das neue Cockpit nimmt Anfragen an und setzt den Antrag selbst auf „erledigt“. Kommt das drei Minuten lang nicht,
meldet das Skript den Fehlschlag, trägt den alten Digest wieder ein und startet das alte Image. Andere Dienste in derselben
Compose-Datei fasst es nicht an.

- **Nur vorwärts:** Eine kleinere oder gleiche Version lehnt es ab. Zurück geht es [von Hand](#9-rückweg).
- **Die Datenbank geht nie zurück.** Hat die Migration sie schon geändert, läuft das alte Cockpit darauf weiter, der Installer ruht bis
  zum nächsten gelungenen Update.
- **Höchstens fünf Updates am Tag**, damit ein gekapertes Konto den Server nicht mit Sicherungen füllt. Weitere Anträge warten.
- **Das Cockpit bekommt nichts dazu**, auch keinen Docker-Socket. Das Skript holt den Antrag ab und nimmt aus ihm nur Nummer, Version
  und Digest. Das Image-Repo steht fest im Skript.

### Einrichten

Voraussetzungen: Debian oder Ubuntu, das Compose-Plugin, ein laufendes Cockpit, das `kern-update` kennt, und eine Compose-Datei, die den
Digest aus der `.env` liest. Fehlt eines davon, zuerst [bestehende Server umstellen](#einmalig-bestehende-server-umstellen).

1. **Die Sicherung.** Ein Skript ohne Argumente, das nur dann mit 0 endet, wenn die Sicherung vollständig ist, und alte Sicherungen
   entfernt. Als `/usr/local/sbin/cockpit-sichern`, mit den Namen Ihrer Instanz:

   ```sh
   #!/bin/sh
   set -eu
   umask 077
   ZIEL=/var/backups/cockpit
   BEHALTEN=10
   TAGE=14
   NEU=$ZIEL/$(date +%Y-%m-%d-%H%M%S)
   mkdir -p "$ZIEL"
   # Nie zwei zugleich, etwa die nächtliche Sicherung und die vor einem Update.
   exec 8>"$ZIEL/sperre"
   flock -w 600 8 || { echo 'Es läuft schon eine Sicherung.' >&2; exit 1; }
   # Ohne die zweite Zeile räumt sh bei einem Abbruch von außen nicht auf.
   trap 'rm -f "$NEU".*.teil' EXIT
   trap 'exit 1' INT TERM HUP
   rm -f "$ZIEL"/*.teil
   # Platz für das Doppelte der letzten Sicherung und 500 MB.
   LETZTE=$(find "$ZIEL" -name '*.dump' | sort | tail -n 1)
   NOETIG=512000
   [ -z "$LETZTE" ] || NOETIG=$((NOETIG + 2 * $(du -k "$LETZTE" | cut -f 1)))
   FREI=$(df -Pk "$ZIEL" | awk 'NR == 2 { print $4 }')
   [ "$FREI" -ge "$NOETIG" ] || { echo "Zu wenig Platz in $ZIEL: $FREI KB frei, $NOETIG KB nötig." >&2; exit 1; }
   cd /opt/<kuerzel>
   docker compose exec -T <postgres-dienst> pg_dumpall -U postgres --roles-only >"$NEU.sql.teil"
   docker compose exec -T <postgres-dienst> pg_dump -U postgres --format=custom --lock-wait-timeout=5min <datenbank> >"$NEU.dump.teil"
   docker compose exec -T <postgres-dienst> pg_restore --list <"$NEU.dump.teil" >/dev/null
   mv "$NEU.sql.teil" "$NEU.sql"
   mv "$NEU.dump.teil" "$NEU.dump"
   # Erst jetzt gehen alte: Eine gescheiterte Sicherung löscht nie eine gute. Es bleiben die letzten zehn und dazu von den letzten
   # 14 Tagen mit einer Sicherung je die neueste, damit viele Updates an einem Tag die älteren nicht verdrängen.
   for ENDUNG in sql dump; do
     find "$ZIEL" -name "*.$ENDUNG" | sort -r | awk -F / -v behalten="$BEHALTEN" -v tage="$TAGE" '
       { tag = substr($NF, 1, 10); neu = (tag != letzter); letzter = tag; n += neu }
       NR > behalten && !(neu && n <= tage)' | xargs -r rm -f --
   done
   ```

   Dass die Sicherung vollständig ist, belegt der Exit-Code von `pg_dump`, an dem `set -e` das Skript sonst beendet. `pg_restore --list`
   liest nur das Inhaltsverzeichnis: Es erkennt eine leere oder fremde Datei, keine beschädigten Daten. Ob sie sich
   zurückspielen lässt, zeigt erst ein [Versuch auf einem Testserver](handbuch/betreuer/sicherung.md#zurückspielen). Im Ordner bleiben die letzten
   zehn Sicherungen und von den letzten 14 Tagen mit einer Sicherung je die neueste, zusammen höchstens 24; legen Sie dort nichts anderes
   ab. **Kopieren Sie die Sicherungen täglich auf einen anderen Rechner:** Diese hier liegen auf demselben Server, gehen mit ihm verloren,
   und nach spätestens 14 Tagen mit Updates ist auch die älteste ersetzt.

2. **Skript und Konfiguration**, beide aus dem Repo beim Tag Ihrer Version:

   ```bash
   sudo install -o root -g root -m 755 cockpit-aktualisieren.sh /usr/local/sbin/cockpit-aktualisieren
   sudo install -o root -g root -m 600 cockpit-aktualisieren.conf.beispiel /etc/cockpit-aktualisieren.conf
   sudo chown root:root /usr/local/sbin/cockpit-sichern && sudo chmod 755 /usr/local/sbin/cockpit-sichern
   sudo nano /etc/cockpit-aktualisieren.conf
   ```

   Läuft der Installer, gehört `INSTALLER_DIENST=cockpit-installer` hinein, sonst bleibt der Wert leer.

3. **Prüfen**, solange kein Antrag offen ist:

   ```bash
   sudo /usr/local/sbin/cockpit-sichern && sudo ls -l /var/backups/cockpit
   sudo /usr/local/sbin/cockpit-aktualisieren
   ```

   Das Skript gibt nichts aus, wenn alles stimmt; sonst nennt es den Grund. Geprüft sind dann Konfiguration, `.env`, Compose-Datei, dass das
   laufende Cockpit daraus stammt und dass es antwortet. Die Sicherung prüft nur der erste Befehl.

4. **cron**, als `/etc/cron.d/cockpit-aktualisieren`:

   ```
   */2 * * * * root /usr/local/sbin/cockpit-aktualisieren 2>&1 | logger -t cockpit-aktualisieren
   ```

   Das Log zeigt `journalctl -t cockpit-aktualisieren`.

5. Im Cockpit unter Verwaltung → Updates „Direkt installieren“ wählen, wenn niemand außerhalb freigibt.

Das Skript aktualisiert sich nicht selbst. Nennt ein Release eine Änderung daran, wiederholen Sie Schritt 2 ohne die Konfiguration.

### Wenn ein Update nicht durchläuft

Bricht ein Lauf ab, etwa durch einen Neustart des Servers, bringt der nächste ihn zu Ende. Den Grund eines Fehlschlags nennen
Verwaltung → Updates und das Log.

| Meldung im Log | Was Sie tun |
| --- | --- |
| „… ist gescheitert (…). Der laufende Stand ist unverändert.“ | Ursache beheben (Platz, Sicherung, Netz), neu beantragen |
| „… ist gescheitert (…). Der alte Stand ist wieder eingetragen und gestartet.“ | Das neue Cockpit lief nicht, oder die Migration scheiterte. Kam das Cockpit bis zum Start, nennt das Log den Pfad zu dessen Ausgabe, lesbar nur für root |
| „Das alte Cockpit läuft wieder, antwortet aber … nicht“ | Der Rückweg ist eingetragen, das Cockpit trotzdem gestört: `docker compose logs cockpit` lesen |
| „… gibt es in der Datenbank nicht …“ | Den Antrag kennt nur das Cockpit oder ein älterer Stand der Datenbank, etwa nach einer Rücksicherung. Das Skript hat seine Schrittdatei gelöscht und den alten Stand gelassen oder wiederhergestellt. Kommt die Meldung ohne Rücksicherung alle zwei Minuten, nennt das laufende Cockpit einen erfundenen Antrag: Instanz auf einen fremden Zugriff prüfen |
| „… steht auf „erledigt“, obwohl der neue Digest nicht in der .env steht …“ | Jemand hat während des Updates eingegriffen. Laufende Version unter Verwaltung → Updates prüfen |
| „… steht wieder auf …“ | Die Datenbank kam aus einer Sicherung. Der alte Stand läuft; ein wieder freigegebener Antrag beginnt von vorn |
| „Der Status ist nicht lesbar …“, „Der Fehlschlag ließ sich nicht melden …“ | Meist antwortet die Datenbank nicht. Läuft sie wieder, macht das Skript selbst weiter |
| „Der alte Stand ließ sich nicht starten …“ | Es versucht es weiter. Bleibt es dabei: `docker compose up -d --no-deps cockpit` und die Meldung lesen |
| „… der Installer startet nicht …“ | Das Update ist erledigt. `docker compose up -d --no-deps cockpit-installer` und die Meldung lesen |
| „Zu wenig freier Arbeitsspeicher“, „Antrag … wartet …“ | Es ist nichts geändert, der Antrag bleibt freigegeben. Das Skript beginnt, sobald 400 MB frei sind |
| „Die Compose-Datei nimmt den Digest nicht überall aus der .env …“, „… braucht genau eine Zeile COCKPIT_IMAGE_DIGEST …“ | Compose-Datei, `.env` und Konfiguration vergleichen; vorher arbeitet das Skript nicht |
| „Das laufende Cockpit wurde mit anderen Compose-Dateien gestartet …“ | `COMPOSE_ORDNER` und `COMPOSE_DATEI` prüfen, oder das Cockpit nur mit dieser Datei neu starten |
| „Das laufende Cockpit stammt nicht aus dem Digest der .env …“ | Jemand hat die `.env` geändert, aber nicht gestartet: Digest prüfen, dann `docker compose up -d --no-deps cockpit` |
| „In der .env steht inzwischen ein anderer Digest …“ | Jemand hat während des Updates eingegriffen: prüfen, ob Cockpit und Installer laufen |
| „… schritt ist beschädigt …“ | Digest in der `.env` und Status des Antrags prüfen, dann `/var/lib/cockpit-aktualisieren/schritt` löschen |

Steht ein Antrag auf „läuft“ und gibt es keine Schrittdatei `/var/lib/cockpit-aktualisieren/schritt`, führt ihn das Skript nicht mehr zu
Ende, etwa weil jemand die Datei gelöscht oder den Antrag von Hand gestartet hat. Prüfen Sie zuerst, welche Version läuft, und schließen
Sie ihn dann ab: `docker compose exec cockpit node dist/cli/index.js kern-update fehlgeschlagen <nummer> start`. Exit-Code 3 heißt, er
steht nicht mehr auf „läuft“, 4, dass es ihn nicht gibt; in beiden Fällen ist nichts zu tun. Gibt es die Datei, warten Sie den nächsten
Lauf ab.

### Von Hand

Reihenfolge, damit das Cockpit den Erfolg selbst bestätigen kann. Ist das Skript eingerichtet, schalten Sie es vorher ab
(`sudo mv /etc/cron.d/cockpit-aktualisieren /root/`) und danach wieder an.

1. Der Betreuer stellt den Antrag im Cockpit, freigegeben wird er wie oben.
2. Am Server die Datenbank [sichern](handbuch/betreuer/sicherung.md#sichern). **Ist der Installer eingerichtet, ihn zuerst anhalten:** Er
   vergleicht den Stand nur zwischen zwei Schritten, eine laufende Installation unterbricht das nicht und träfe auf die neue Datenbank.

   ```bash
   docker compose stop cockpit-installer
   ```

3. Den neuen Digest als `COCKPIT_IMAGE_DIGEST` in die `.env` eintragen, dann:

   ```bash
   docker compose pull cockpit
   docker compose run --rm --no-deps cockpit node dist/cli/index.js migrieren
   docker compose exec cockpit node dist/cli/index.js kern-update start <nummer>
   docker compose up -d --no-deps cockpit
   ```

   Die dritte Zeile setzt den freigegebenen Antrag auf „läuft“, noch im alten Cockpit; nur dann bestätigt ihn das neue. Ohne Antrag
   und bei einem Cockpit, das `kern-update` noch nicht kennt, entfällt sie.

4. **Ist der Installer eingerichtet**, bekommt er immer dasselbe Image, denn beide teilen sich das Schema:

   ```bash
   docker compose up -d --no-deps cockpit-installer
   ```

   Bleibt er auf dem alten Stand, hält er an und schreibt `Installer angehalten` ins Log.
5. Prüfen, dass Verwaltung → Updates die neue Version und den neuen Digest zeigen. „Verfügbar“ zeigt bis zum nächsten Lauf der
   [Versions-Wache](agenten-api.md#die-versions-wache) (`version-cockpit`) den Befund von vor dem Update; ein Agent kann sie sofort anstoßen.

**In Coolify** gibt es diese Befehle nicht: den Installer auf dem Server mit `docker stop <installer-container>` anhalten, den
Digest in der Compose-Datei des Service an allen Stellen ändern und neu ausrollen („Redeploy“). `cockpit-migrieren` läuft dabei
von selbst vor den beiden anderen Diensten.

### Einmalig: bestehende Server umstellen

`kern-update` gibt es erst ab der Version, die auch das Skript mitbringt. **Das Update auf diese Version geht deshalb noch von
Hand**, ohne die Zeile mit `kern-update start`. Bis dahin stand der Digest außerdem fest in der Compose-Datei, an drei Stellen. Beides in
einem Zug:

1. `compose.yaml` und `.env` kopieren (Rückweg).
2. In der `.env` eine Zeile mit dem Digest ergänzen, der **jetzt** läuft: `COCKPIT_IMAGE_DIGEST=sha256:…`
3. In der `compose.yaml` alle drei Stellen auf diese Variable umstellen:

   ```yaml
     cockpit:
       image: ghcr.io/stefan39/cockpit@${COCKPIT_IMAGE_DIGEST}
       environment:
         COCKPIT_IMAGE_DIGEST: "${COCKPIT_IMAGE_DIGEST}"
     cockpit-installer:
       image: ghcr.io/stefan39/cockpit@${COCKPIT_IMAGE_DIGEST}
   ```

4. Prüfen, dass sich nichts geändert hat: `docker compose config --images | grep stefan39/cockpit` nennt den alten Digest, und
   `docker compose up -d --no-deps --dry-run cockpit` will keinen Container neu anlegen („Running“, nicht „Recreate“).
5. Das Update [von Hand](#von-hand) ausführen, dann das Skript [einrichten](#einrichten). Ab dann genügt der Knopf im Cockpit.

## 9. Rückweg

Scheitert ein Update, nimmt das Skript es selbst zurück. **Von Hand** gehen Sie zurück, wenn das neue Cockpit läuft, Sie es aber nicht
behalten wollen: Eine kleinere Version spielt das Skript nie ein.

Der Regelweg ist **das ältere Image auf der neueren Datenbank**, ohne `migrieren`. Den vorherigen Digest nennt der letzte Antrag unter
Verwaltung → Updates. Mit Installer zuerst `docker compose stop cockpit-installer`, dann den vorherigen Digest als `COCKPIT_IMAGE_DIGEST`
in die `.env` eintragen und:

```bash
docker compose pull cockpit
docker compose up -d --no-deps cockpit
docker compose up -d --no-deps cockpit-installer   # nur mit Installer
```

**Steht der Freigabemodus auf „Automatisch installieren“, stellen Sie ihn vorher um**, sonst beantragt das Cockpit dieselbe Version im
nächsten Wartungsfenster wieder. Steht gerade ein Antrag auf „läuft“, warten Sie erst das Skript ab. Eingerichtet bleiben darf es: Es arbeitet mit dem Digest weiter, der in
der `.env` steht. In Coolify den Digest an allen Stellen der Compose-Datei zurücksetzen und neu ausrollen.

Die meisten Migrationen sind additiv; ein Cockpit, das weniger Migrationen kennt, startet mit einer Warnung im Log. Der Installer
dagegen arbeitet nicht auf einer Datenbank, die neuer ist als sein Image: Bis zum nächsten neueren Image ruht er und
schreibt das ins Log. Führt der Weg auf eine Version ohne `kern-update`, geht auch das nächste Update wieder von Hand.

**Ausnahme: Module mit `domains_aus`** (ab 2.10). Ist ein solches Modul aktiv, führt der Weg auf 2.9.0 nicht über das
ältere Image allein: 2.9.0 kennt das Feld nicht und antwortet auf den meisten Modulseiten mit einem Fehler, sein Installer
ruht (die Datenbank ist neuer), und 2.10 installiert keine ältere Paketversion. Zurück geht es dann nur mit der
Datenbanksicherung von vor dem Modul-Update, sonst nach vorn mit einer Korrektur. Legen Sie deshalb unmittelbar vor dem
ersten solchen Modul-Update eine [Sicherung](handbuch/betreuer/sicherung.md) an.

**Ausnahme: Module ohne `ansicht`** (ab 2.13). Ist ein solches Modul installiert, führt der Weg auf 2.12.0 nicht über das ältere Image
allein: 2.12.0 kennt Module ohne `ansicht` nicht, und alle Modulseiten fallen aus. Zurück geht es dann nur mit der Datenbanksicherung
von vor der Installation, sonst nach vorn mit einer Korrektur. Legen Sie deshalb unmittelbar vor der ersten Installation eines solchen
Moduls eine [Sicherung](handbuch/betreuer/sicherung.md) an.

Auf 2.12.0 läuft außerdem kein Code von Modulen aus der privaten Quelle: Er wird nicht geladen, deklarierte Seiten bleiben.

Erst wenn das nicht reicht, wird die Datenbank zurückgenommen — sie **löscht dabei Daten**. Vorgehen und
Warnungen stehen im Handbuch unter „Rückwärts: wann, von wem, womit“.

## Was hier bewusst nicht vorkommt

- Kein Schreibzugriff des Cockpits auf das Volume `cockpit-module`: Es ist dort nur lesend eingehängt, Code legt allein der
  Installer ab.
- Kein Zugriff des Cockpits auf Docker, SSH oder GHCR. Es fragt auch nie selbst nach neuen Versionen: Was
  verfügbar ist, meldet eine Wache des Admin-Agenten.
- Kein automatisches Migrieren beim Start. Ein Image-Update würde sonst die Datenbank ohne Freigabe verändern.
- Kein Docker-Socket in irgendeinem Container: Das Update-Skript läuft auf dem Server selbst.
- Kein bewegliches Tag in der Compose-Datei. Was läuft, ist genau ein Digest.
