#!/bin/sh
# Smoke-Test für `cockpit-aktualisieren.sh` (COPI-261): ein Wegwerf-Stack aus der echten Compose-Vorlage, mit Datenbank und einem
# Nachbardienst, dazu eine lokale Registry mit Images, die aus einem gebauten Cockpit abgeleitet sind.
#
# LÄUFT NUR LOKAL, NICHT IN DER CI (rund eine Viertelstunde). Wer das Skript, die Vorlage oder `kern-update` ändert, startet ihn selbst:
#   docker build -f docker/Dockerfile -t cockpit:lokal .
#   sh docker/smoke-aktualisieren.sh cockpit:lokal [fall ...]
# Ohne Fälle laufen alle; ihre Namen stehen am Ende dieser Datei.
#
# Das Skript unter Test braucht Linux. Es läuft deshalb in einem Debian-Container, der NUR FÜR DIESEN TEST den Docker-Socket bekommt; so
# geht es auch auf macOS mit Docker Desktop. Ausgetauscht sind darin allein das Image-Repo und die Zeitgrenzen, in einer Kopie. Vor
# `docker` steht dort ein Stellvertreter, der an einer gewählten Stelle abbricht, hängt oder etwas anderes antwortet.
#
# Alle Namen sind je Lauf eigene, der Port der Registry ist zufällig. Am Ende entfernt der Test alles, was er angelegt hat, und nur das.
#
# Die Fälle ruft `innen` über ihren Namen auf, das sieht shellcheck nicht.
# shellcheck disable=SC2329
set -eu

fehler() {
  echo "SMOKE-TEST FEHLGESCHLAGEN: $1" >&2
  if [ -f /smoke/log ]; then
    echo '--- Ausgabe des Skripts ---' >&2
    cat /smoke/log >&2
    echo '--- Schrittdatei ---' >&2
    cat "$SCHRITT" >&2 2>/dev/null || true
    echo '--- Cockpit ---' >&2
    docker logs --tail 40 "$NAME-cockpit-1" 2>&1 | grep '^{' >&2 || true
  fi
  exit 1
}

# Wartet bis zu 90 Sekunden auf ein Kommando.
warten_auf() {
  ZEIT=0
  until "$@" >/dev/null 2>&1; do
    ZEIT=$((ZEIT + 1))
    [ "$ZEIT" -lt 90 ] || return 1
    sleep 1
  done
}

# ======================================================================================================================================
# Außen: Images, Registry und der Container für das Skript.
# ======================================================================================================================================

aussen() {
  BASIS=${1:?Nutzung: smoke-aktualisieren.sh <image> [fall ...]}
  shift
  NAME=cockpit-smoke-akt-$$
  HIER=$(cd "$(dirname "$0")" && pwd)
  BAU=$(mktemp -d)
  REPO=
  GEHOLT=
  trap aussen_ende EXIT
  trap 'exit 1' INT TERM

  echo 'Vorbereitung: Registry, Images und Läufer'
  for WERKZEUG in registry:2 docker:29-cli debian:bookworm-slim postgres:16-alpine; do
    docker image inspect "$WERKZEUG" >/dev/null 2>&1 || { docker pull -q "$WERKZEUG" >/dev/null && GEHOLT="$GEHOLT $WERKZEUG"; }
  done
  registry_starten || fehler 'die Registry startet nicht'

  printf 'CREATE TABLE cockpit.smoke_neu (id int);\n' >"$BAU/gut.sql"
  printf 'CREATE TABLE cockpit.smoke_neu (id int);\nSELECT 1 / 0;\n' >"$BAU/kaputt.sql"
  printf 'DROP TABLE cockpit.smoke_neu;\n' >"$BAU/down.sql"
  MIT_MIGRATION='COPY gut.sql ./db/migrations/9999_smoke.up.sql
COPY down.sql ./db/migrations/9999_smoke.down.sql'
  bauen uralt 2.89.0 ''
  bauen alt 2.90.0 ''
  bauen gut 2.91.0 "$MIT_MIGRATION"
  bauen migration 2.92.0 'COPY kaputt.sql ./db/migrations/9999_smoke.up.sql
COPY down.sql ./db/migrations/9999_smoke.down.sql'
  bauen startnicht 2.93.0 "$MIT_MIGRATION
CMD [\"node\", \"-e\", \"process.exit(1)\"]"
  # Diese Adresse hat kein Container: Das Cockpit meldet sich in der Datenbank und scheitert danach am Lauschen.
  bauen stumm 2.94.0 "$MIT_MIGRATION
ENV HOST=203.0.113.1"

  printf '%s\n' 'FROM docker:29-cli AS cli' 'FROM debian:bookworm-slim' 'COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker' \
    'COPY --from=cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose' >"$BAU/Dockerfile"
  docker build -q -t "$NAME-laeufer" "$BAU" >/dev/null
  docker run -d --init --name "$NAME-laeufer" -v /var/run/docker.sock:/var/run/docker.sock "$NAME-laeufer" sleep infinity >/dev/null
  docker exec "$NAME-laeufer" mkdir -p /smoke /var/lib/docker
  for DATEI in "$HIER/smoke-aktualisieren.sh" "$HIER/cockpit-aktualisieren.sh" "$HIER/cockpit-aktualisieren.conf.beispiel" "$HIER/compose.fragment.yaml" \
    "$HIER/../docs/installation.md" "$BAU/digests"; do
    docker cp -q "$DATEI" "$NAME-laeufer:/smoke/"
  done
  docker exec "$NAME-laeufer" chown -R root:root /smoke
  docker exec -e SMOKE_INNEN=ja -e NAME="$NAME" -e REPO="$REPO" "$NAME-laeufer" sh /smoke/smoke-aktualisieren.sh "$@"
}

# Im Netz des Docker-Dienstes, nur an 127.0.0.1: Von dort zieht er die Images, unter Docker Desktop also in dessen VM. Ein veröffentlichter
# Port wäre dort nicht erreichbar. Ist der gewürfelte Port belegt, endet die Registry, und es kommt der nächste.
registry_starten() {
  for _ in 1 2 3 4 5; do
    PORT=$((20000 + $(od -An -N2 -tu2 /dev/urandom) % 12000))
    docker run -d --name "$NAME-registry" --network host -e REGISTRY_HTTP_ADDR="127.0.0.1:$PORT" registry:2 >/dev/null
    REPO=127.0.0.1:$PORT/cockpit
    sleep 2
    if docker exec "$NAME-registry" wget -qO- "http://127.0.0.1:$PORT/v2/" >/dev/null 2>&1; then return 0; fi
    docker rm -fv "$NAME-registry" >/dev/null
  done
  return 1
}

# bauen <name> <version> <zeilen>: abgeleitetes Image, in die Registry geschoben und lokal wieder entfernt.
bauen() {
  printf 'FROM %s\n%s\nENV COCKPIT_VERSION=%s COCKPIT_COMMIT=0123456\n' "$BASIS" "$3" "$2" >"$BAU/Dockerfile"
  docker build -q -t "$REPO:$1" "$BAU" >/dev/null
  WERT=$(docker push "$REPO:$1" | sed -n 's/.*digest: \(sha256:[0-9a-f]*\) .*/\1/p')
  [ -n "$WERT" ] || fehler "das Image $1 ließ sich nicht in die Registry schieben"
  echo "$1=$WERT" >>"$BAU/digests"
  docker image rm "$REPO:$1" >/dev/null
}

aussen_ende() {
  docker rm -f "$NAME-laeufer" >/dev/null 2>&1 || true
  docker ps -aq --filter "label=com.docker.compose.project=$NAME" | xargs docker rm -fv >/dev/null 2>&1 || true
  docker volume ls -q --filter "label=com.docker.compose.project=$NAME" | xargs docker volume rm >/dev/null 2>&1 || true
  docker network ls -q --filter "label=com.docker.compose.project=$NAME" | xargs docker network rm >/dev/null 2>&1 || true
  docker rm -fv "$NAME-registry" >/dev/null 2>&1 || true
  [ -z "$REPO" ] || docker image ls -a --digests --format '{{.Repository}}@{{.Digest}} {{.Repository}}:{{.Tag}}' "$REPO" | xargs docker image rm >/dev/null 2>&1 || true
  docker image rm "$NAME-laeufer" >/dev/null 2>&1 || true
  # shellcheck disable=SC2086
  [ -z "$GEHOLT" ] || docker image rm $GEHOLT >/dev/null 2>&1 || true
  rm -rf "$BAU"
}

# ======================================================================================================================================
# Innen: der Stack und die Fälle.
# ======================================================================================================================================

STACK=/opt/${NAME:-}
ENVDATEI=$STACK/.env
ZUSTAND=/var/lib/cockpit-aktualisieren
SCHRITT=$ZUSTAND/schritt

digest() { sed -n "s/^$1=//p" /smoke/digests; }
dc() { docker compose --project-directory "$STACK" -f "$STACK/compose.yaml" "$@" 2>/smoke/dc; }
sql() { docker exec -i "$NAME-db-1" psql -h 127.0.0.1 -U cockpit -d "${2:-cockpit}" -v ON_ERROR_STOP=1 -Atqc "$1"; }
cli() { dc run --rm --no-deps -T "$1" node dist/cli/index.js "$2"; }

stack_anlegen() {
  mkdir -p "$STACK"
  {
    sed -e "s#ghcr.io/stefan39/cockpit@#$REPO@#" -e 's/<KUERZEL>/smoke/' -e 's/<INSTANZNAME>/Smoke/' -e '/^volumes:/,$d' \
      -e '/^  cockpit:$/a\    depends_on: ["db", "nachbar"]' /smoke/compose.fragment.yaml
    printf '%s\n' '  db:' '    image: postgres:16-alpine' '    command: ["postgres", "-c", "fsync=off"]' '    networks: ["backend"]' \
      '    environment: { POSTGRES_USER: cockpit, POSTGRES_PASSWORD: smoke, POSTGRES_DB: cockpit }' '    tmpfs: ["/var/lib/postgresql/data"]' \
      '  nachbar:' '    image: postgres:16-alpine' '    command: ["sleep", "infinity"]' '    init: true' \
      'volumes:' '  cockpit-module:' 'networks:' '  frontend:' '  backend:'
  } >"$STACK/compose.yaml"
  # Zeilen, die ein unvorsichtiges Umschreiben beschädigt: CRLF, Latin-1, Sonderzeichen, kein Zeilenende am Schluss.
  {
    # shellcheck disable=SC2016
    printf '# Zugänge\r\n# Latin-1: \344\n\nSONDER='\''a$b "c" \\n & / #'\''\nCOCKPIT_DATABASE_URL=postgres://cockpit:smoke@db:5432/cockpit\n'
    printf 'COCKPIT_IMAGE_DIGEST=%s\nCOCKPIT_AUTH_SECRET=%s\n' "$(digest alt)" "$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    printf 'COCKPIT_INSTALLER_URL=postgres://smoke_installer:smoke@db:5432/cockpit\nCOCKPIT_LESER_URL=postgres://smoke_leser:smoke@db:5432/cockpit\n'
    printf 'COMPOSE_PROFILES=\nLETZTE=ohne Zeilenende'
  } >/smoke/env
  cp /smoke/env "$ENVDATEI"

  dc up -d db nachbar || fehler 'Datenbank und Nachbar starten nicht'
  # Über TCP: Am Socket meldet sich schon der Hilfsserver der Erstinitialisierung.
  warten_auf docker exec "$NAME-db-1" pg_isready -h 127.0.0.1 -U cockpit || fehler 'die Datenbank startet nicht'
  cli cockpit migrieren >/smoke/log 2>&1 || fehler 'das Schema entsteht nicht'
  dc --profile installer run --rm --no-deps -T cockpit-installer node dist/cli/index.js installer-sql >/smoke/rollen.sql || fehler 'installer-sql scheiterte'
  sql 'CREATE DATABASE vorlage TEMPLATE cockpit' postgres
  # Ab jetzt weicht die Datei von beiden laufenden Diensten ab: Ein `up` ohne `--no-deps` würde sie neu anlegen.
  sed -i -e 's/^  db:$/&\n    labels: { smoke: "geaendert" }/' -e 's/^  nachbar:$/&\n    labels: { smoke: "geaendert" }/' "$STACK/compose.yaml"
  unberuehrt >/smoke/unberuehrt

  # shellcheck disable=SC2016
  printf '%s\n' '#!/bin/sh' 'echo lauf >>/smoke/sicherungen' 'exit "$(cat /smoke/sicherung-code)"' >/usr/local/sbin/cockpit-sichern
  chmod 755 /usr/local/sbin/cockpit-sichern
  cp /usr/local/sbin/cockpit-sichern /smoke/cockpit-sichern
  stellvertreter_anlegen
}

unberuehrt() { docker inspect --format '{{.Id}} {{.State.StartedAt}} {{.RestartCount}}' "$NAME-db-1" "$NAME-nachbar-1"; }

# Der Stellvertreter für `docker`, nur für das Skript unter Test. Die Regel gilt für den ersten passenden Aufruf, `immer` für jeden: Dort
# entscheidet die Aktion mit ihrem Exit-Code, ob der echte Aufruf folgt.
stellvertreter_anlegen() {
  cat >/usr/local/sbin/docker <<'STELLVERTRETER'
#!/bin/sh
echo "$*" >>/smoke/aufrufe
if [ -f /smoke/regel ]; then
  { read -r WANN; read -r MUSTER; } </smoke/regel
  case "$*" in
    *"$MUSTER"*)
      if [ "$WANN" = immer ]; then
        sh /smoke/aktion || exit
        exec /usr/local/bin/docker "$@"
      fi
      mv /smoke/regel /smoke/regel.benutzt
      case $WANN in
        statt) exec sh /smoke/aktion "$@" ;;
        vor) sh /smoke/aktion ;;
        nach)
          /usr/local/bin/docker "$@"
          CODE=$?
          sh /smoke/aktion
          exit "$CODE"
          ;;
      esac
      ;;
  esac
fi
exec /usr/local/bin/docker "$@"
STELLVERTRETER
  chmod 755 /usr/local/sbin/docker
}

# regel <vor|nach|statt|immer> <muster> <aktion>
regel() {
  printf '%s\n%s\n' "$1" "$2" >/smoke/regel
  printf '%s\n' "$3" >/smoke/aktion
}
# shellcheck disable=SC2016
ABBRUCH='kill -9 "$(cat /smoke/pid)"'

# neu [installer]: frische Datenbank, das alte Cockpit läuft, das Skript hat keinen Zustand.
neu() {
  rm -rf "$ZUSTAND" /smoke/regel /smoke/regel.benutzt /smoke/sicherungen /smoke/log /smoke/aufrufe
  echo 0 >/smoke/sicherung-code
  cp /smoke/cockpit-sichern /usr/local/sbin/cockpit-sichern
  # `kill` statt `stop`: Ein Installer, der gerade erst startet, schöpft sonst seine Frist von 60 Sekunden aus.
  dc --profile installer kill cockpit cockpit-installer || true
  dc --profile installer rm -sf cockpit cockpit-installer >/dev/null || fehler 'das Cockpit lässt sich nicht entfernen'
  sql 'DROP DATABASE IF EXISTS cockpit WITH (FORCE)' postgres
  sql 'CREATE DATABASE cockpit TEMPLATE vorlage' postgres
  docker exec -i "$NAME-db-1" psql -h 127.0.0.1 -U cockpit -d cockpit -v ON_ERROR_STOP=1 -v installer_passwort=smoke -v leser_passwort=smoke -q </smoke/rollen.sql >/dev/null
  sed "s/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=${1:-}/" /smoke/env >/smoke/env-soll
  cp /smoke/env-soll "$ENVDATEI"
  chown 1000:1000 "$ENVDATEI"
  chmod 640 "$ENVDATEI"
  sed -e "s#^COMPOSE_ORDNER=.*#COMPOSE_ORDNER=$STACK#" -e "s/^INSTALLER_DIENST=.*/INSTALLER_DIENST=${1:+cockpit-installer}/" /smoke/cockpit-aktualisieren.conf.beispiel >/etc/cockpit-aktualisieren.conf
  chmod 600 /etc/cockpit-aktualisieren.conf
  sed -e "s#^REPO=.*#REPO=$REPO#" -e 's/^ZEIT_ERLEDIGT=.*/ZEIT_ERLEDIGT=40/' -e 's/^MIN_PLATZ_MB=.*/MIN_PLATZ_MB=100/' /smoke/cockpit-aktualisieren.sh >/smoke/skript
  # shellcheck disable=SC2086
  dc up -d --no-deps cockpit ${1:+cockpit-installer} || fehler 'das alte Cockpit startet nicht'
  warten_auf docker exec "$NAME-cockpit-1" wget -qO- http://127.0.0.1:3000/gesund || fehler 'das alte Cockpit antwortet nicht'
  [ -z "${1:-}" ] || warten_auf installer_arbeitet || fehler 'der Installer arbeitet nicht'
  ALTER_CONTAINER=$(docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$NAME-cockpit-1")
}
installer_arbeitet() { docker logs "$NAME-cockpit-installer-1" 2>&1 | grep -q '"msg":"Installer arbeitet"'; }

grenze() { sed -i "s/^$1=.*/$1=$2/" /smoke/skript; }

# beantragen <image> <version>: ein freigegebener Antrag im Modus `direkt`. Setzt ANTRAG.
beantragen() {
  ANTRAG=$(sql "INSERT INTO cockpit.eingriff (art, ziel_digest, digest_vorher, beantragt_von, freigabe_modus) VALUES ('cockpit-image', '$1', '$(digest alt)', 'smoke', 'direkt') RETURNING id")
  sql "UPDATE cockpit.eingriff SET status = 'freigegeben', ziel_version = '$2' WHERE id = $ANTRAG"
}

# skript <erwarteter exit-code>
skript() {
  # Nach einem Abbruch hält ein letzter Docker-Aufruf die Sperre noch einen Moment.
  [ ! -f "$ZUSTAND/sperre" ] || flock "$ZUSTAND/sperre" true
  env -i sh /smoke/skript >/smoke/log 2>&1 &
  echo $! >/smoke/pid
  CODE=0
  wait $! 2>/dev/null || CODE=$?
  [ "$CODE" -eq "$1" ] || fehler "Exit $CODE statt $1"
  [ ! -e /smoke/sql-scheiterte ] || fehler 'die Datenbank hat das SQL der Aktion abgewiesen'
}
unterbrochen() {
  skript 137
  [ -f /smoke/regel.benutzt ] || fehler 'die Stelle für den Abbruch kam nie'
}

hat_status() {
  WERT=$(sql "SELECT status FROM cockpit.eingriff WHERE id = $ANTRAG")
  [ "$WERT" = "$1" ] || fehler "der Antrag steht auf $WERT statt $1"
}
hat_grund() { [ -n "$(sql "SELECT 1 FROM cockpit.eingriff WHERE id = $ANTRAG AND fehler_grund LIKE '%$1%'")" ] || fehler "der Grund nennt nicht: $1"; }
log_sagt() { grep -qF "$1" /smoke/log || fehler "im Log fehlt: $1"; }
nennt_image() { [ "$(docker inspect --format '{{.Config.Image}}' "$1")" = "$REPO@$2" ] || fehler "$1 läuft nicht mit dem erwarteten Image"; }

# Die `.env` nennt <digest>, sonst ist sie Byte für Byte wie vorher, mit Besitzer und Modus.
env_nennt() {
  sed "s/^COCKPIT_IMAGE_DIGEST=.*/COCKPIT_IMAGE_DIGEST=$1/" /smoke/env-soll | cmp -s - "$ENVDATEI" || fehler 'die .env ist nicht wie erwartet'
  [ "$(stat -c '%u:%g %a' "$ENVDATEI")" = '1000:1000 640' ] || fehler 'Besitzer oder Modus der .env haben sich geändert'
}
ohne_rest() {
  [ ! -e "$SCHRITT" ] || fehler 'die Schrittdatei liegt noch da'
  [ "$(find "$STACK" -name '.env*' | wc -l)" -eq 1 ] || fehler 'neben der .env liegt ein Rest'
  [ -z "$(docker ps -aq --filter "name=cockpit-aktualisieren-$NAME")" ] || fehler 'ein Hilfscontainer ist übrig'
}

# laeuft_mit <image>: `.env`, Cockpit und, wenn eingerichtet, Installer stehen auf diesem Stand, und das Cockpit antwortet.
laeuft_mit() {
  env_nennt "$(digest "$1")"
  nennt_image "$NAME-cockpit-1" "$(digest "$1")"
  warten_auf docker exec "$NAME-cockpit-1" wget -qO- http://127.0.0.1:3000/gesund || fehler 'das Cockpit antwortet nicht'
  if grep -q '^INSTALLER_DIENST=.' /etc/cockpit-aktualisieren.conf; then
    nennt_image "$NAME-cockpit-installer-1" "$(digest "$1")"
    [ "$(docker inspect --format '{{.State.Running}}' "$NAME-cockpit-installer-1")" = true ] || fehler 'der Installer läuft nicht'
  fi
  ohne_rest
}
# Dasselbe Cockpit, nie neu gestartet.
unveraendert() {
  [ "$(docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$NAME-cockpit-1")" = "$ALTER_CONTAINER" ] || fehler 'das laufende Cockpit wurde angefasst'
  laeuft_mit alt
}
sicherungen() { [ "$(cat /smoke/sicherungen 2>/dev/null | wc -l)" -eq "$1" ] || fehler "erwartet $1 Sicherungen"; }
gescheitert() {
  hat_status fehlgeschlagen
  hat_grund "$1"
}

# --- Die Fälle -------------------------------------------------------------------------------------------------------------------------

fall_gelingt_mit_installer() {
  neu installer
  docker pull -q "$REPO@$(digest uralt)" >/dev/null
  skript 0
  [ ! -s /smoke/log ] || fehler 'ohne Antrag gibt das Skript etwas aus'
  beantragen "$(digest gut)" 2.91.0
  skript 0
  hat_status erledigt
  laeuft_mit gut
  sicherungen 1
  [ "$(sql "SELECT count(*) FROM cockpit.schema_migrations WHERE id = '9999_smoke'")" = 1 ] || fehler 'die Migration lief nicht'
  warten_auf installer_arbeitet || fehler 'der Installer arbeitet nicht mit dem neuen Image'
  docker image ls -a --digests --format '{{.Digest}}' "$REPO" | sort >/smoke/ist
  printf '%s\n%s\n' "$(digest alt)" "$(digest gut)" | sort | cmp -s - /smoke/ist || fehler 'es bleiben nicht genau das laufende und das vorige Image'
  skript 0
  [ ! -s /smoke/log ] || fehler 'der Lauf danach tut etwas'
}

fall_gelingt_ohne_installer() {
  neu
  beantragen "$(digest gut)" 2.91.0
  skript 0
  hat_status erledigt
  laeuft_mit gut
  if grep -q 'cockpit-installer' /smoke/aufrufe; then fehler 'das Skript fasst einen Installer an, den es nicht gibt'; fi
}

fall_sicherung_scheitert() {
  neu
  beantragen "$(digest gut)" 2.91.0
  echo 1 >/smoke/sicherung-code
  skript 0
  gescheitert Sicherung
  unveraendert
}

fall_image_fehlt() {
  neu
  beantragen "sha256:$(printf 'ab%.0s' $(seq 1 32))" 2.91.0
  skript 0
  gescheitert laden
  unveraendert
}

fall_image_mit_anderer_version() {
  neu
  beantragen "$(digest gut)" 2.99.0
  skript 0
  gescheitert Version
  unveraendert
}

fall_migration_scheitert() {
  neu installer
  beantragen "$(digest migration)" 2.92.0
  skript 0
  gescheitert Migration
  laeuft_mit alt
}

fall_startet_nicht() {
  neu installer
  beantragen "$(digest startnicht)" 2.93.0
  skript 0
  gescheitert gestartet
  # Die Migration bleibt: Das alte Cockpit läuft auf der neueren Datenbank, der Installer ruht dort.
  [ "$(sql "SELECT count(*) FROM cockpit.schema_migrations WHERE id = '9999_smoke'")" = 1 ] || fehler 'die Datenbank ging zurück'
  laeuft_mit alt
  log_sagt 'ruht der Installer'
}

fall_meldet_sich_lauscht_nicht() {
  neu
  beantragen "$(digest stumm)" 2.94.0
  regel vor 'kern-update fehlgeschlagen' "$(printf 'PGPASSWORD= /usr/local/bin/docker exec %s-db-1 psql -h 127.0.0.1 -U cockpit -d cockpit -Atqc "SELECT version FROM cockpit.instanz" >/smoke/gemeldet' "$NAME")"
  skript 0
  gescheitert gestartet
  [ "$(cat /smoke/gemeldet)" = '2.94.0+0123456' ] || fehler 'das neue Cockpit hatte sich gar nicht gemeldet'
  laeuft_mit alt
}

fall_abbruch_vor_start() {
  neu
  beantragen "$(digest gut)" 2.91.0
  regel statt 'kern-update start' "$ABBRUCH"
  unterbrochen
  hat_status freigegeben
  [ -f "$SCHRITT" ] || fehler 'die Schrittdatei fehlt'
  skript 0
  hat_status erledigt
  laeuft_mit gut
}

fall_abbruch_nach_schritt_3() {
  neu
  beantragen "$(digest gut)" 2.91.0
  regel nach 'kern-update start' "$ABBRUCH"
  unterbrochen
  hat_status laeuft
  skript 0
  gescheitert Platz
  unveraendert
}

fall_abbruch_vor_migration() {
  neu installer
  beantragen "$(digest gut)" 2.91.0
  regel statt 'index.js migrieren' "$ABBRUCH"
  unterbrochen
  hat_status laeuft
  env_nennt "$(digest gut)"
  skript 0
  gescheitert Migration
  laeuft_mit alt
}

fall_abbruch_nach_schritt_5() {
  neu installer
  beantragen "$(digest startnicht)" 2.93.0
  regel nach 'up -d --no-deps cockpit' "$ABBRUCH"
  unterbrochen
  hat_status laeuft
  skript 0
  gescheitert gestartet
  laeuft_mit alt
}

fall_abbruch_nach_schritt_5_und_erledigt() {
  neu installer
  beantragen "$(digest gut)" 2.91.0
  regel nach 'up -d --no-deps cockpit' "$ABBRUCH"
  unterbrochen
  warten_auf sh -c "[ \"\$(/usr/local/bin/docker exec $NAME-db-1 psql -h 127.0.0.1 -U cockpit -d cockpit -Atqc 'SELECT status FROM cockpit.eingriff WHERE id = $ANTRAG')\" = erledigt ]" ||
    fehler 'das neue Cockpit bestätigt sich nicht'
  skript 0
  laeuft_mit gut
}

fall_erledigt_im_letzten_moment() {
  neu installer
  grenze ZEIT_ERLEDIGT 0
  beantragen "$(digest gut)" 2.91.0
  # Zwischen dem Ende der Wartezeit und der Meldung des Fehlschlags bestätigt sich das neue Cockpit doch noch.
  regel vor 'kern-update fehlgeschlagen' "until [ \"\$(/usr/local/bin/docker exec $NAME-db-1 psql -h 127.0.0.1 -U cockpit -d cockpit -Atqc 'SELECT status FROM cockpit.eingriff WHERE id = $ANTRAG')\" = erledigt ]; do sleep 1; done"
  skript 0
  [ -f /smoke/regel.benutzt ] || fehler 'der Fehlschlag wurde nie gemeldet'
  hat_status erledigt
  laeuft_mit gut
}

fall_abbruch_nach_schritt_7() {
  neu installer
  beantragen "$(digest startnicht)" 2.93.0
  regel nach 'kern-update fehlgeschlagen' "$ABBRUCH"
  unterbrochen
  hat_status fehlgeschlagen
  env_nennt "$(digest startnicht)"
  # Noch einmal, mitten in der Rücknahme: Die `.env` ist schon zurück, das alte Cockpit noch nicht gestartet.
  regel statt 'up -d --no-deps cockpit' "$ABBRUCH"
  unterbrochen
  env_nennt "$(digest alt)"
  skript 0
  laeuft_mit alt
}

fall_rueckzug() {
  neu
  beantragen "$(digest gut)" 2.91.0
  regel vor 'kern-update start' "/usr/local/bin/docker exec $NAME-db-1 psql -h 127.0.0.1 -U cockpit -d cockpit -qc \"UPDATE cockpit.eingriff SET status = 'zurueckgezogen' WHERE id = $ANTRAG\""
  skript 0
  log_sagt zurückgezogen
  hat_status zurueckgezogen
  unveraendert
  sicherungen 0
}

fall_datenbank_faellt_aus() {
  neu
  beantragen "$(digest startnicht)" 2.93.0
  regel nach 'up -d --no-deps cockpit' "/usr/local/bin/docker network disconnect ${NAME}_backend $NAME-db-1"
  skript 1
  log_sagt 'Es bleibt alles, wie es ist'
  cp "$SCHRITT" /smoke/schritt-vorher
  skript 1
  cmp -s "$SCHRITT" /smoke/schritt-vorher || fehler 'die Schrittdatei hat sich ohne Datenbank geändert'
  env_nennt "$(digest startnicht)"
  docker network connect --alias db "${NAME}_backend" "$NAME-db-1"
  hat_status laeuft
  skript 0
  gescheitert gestartet
  laeuft_mit alt
}

fall_docker_haengt() {
  neu
  grenze ZEIT_LADEN 3
  beantragen "$(digest gut)" 2.91.0
  regel statt "pull $REPO" 'exec sleep 600'
  skript 0
  gescheitert laden
  unveraendert

  neu
  grenze ZEIT_CONTAINER 20
  beantragen "$(digest gut)" 2.91.0
  regel statt 'up -d --no-deps cockpit' 'exec sleep 600'
  skript 0
  gescheitert gestartet
  laeuft_mit alt

  neu
  grenze ZEIT_KURZ 5
  regel statt 'kern-update naechster' "trap '' TERM; sleep 600"
  skript 1
  unveraendert
}

fall_zu_wenig_platz() {
  neu
  grenze MIN_PLATZ_MB 99999999
  beantragen "$(digest gut)" 2.91.0
  skript 0
  gescheitert Platz
  unveraendert
  sicherungen 0

  # Ohne Arbeitsspeicher startet nicht einmal der Container für `start`; der Antrag wartet.
  neu
  grenze MIN_SPEICHER_MB 99999999
  beantragen "$(digest gut)" 2.91.0
  skript 0
  log_sagt 'Zu wenig freier Arbeitsspeicher'
  hat_status freigegeben
  if grep -q ' run --rm ' /smoke/aufrufe; then fehler 'trotz zu wenig Arbeitsspeicher startete ein Hilfscontainer'; fi
  unveraendert
  sicherungen 0
  grenze MIN_SPEICHER_MB 1
  skript 0
  hat_status erledigt
  laeuft_mit gut
}

fall_falsche_antworten() {
  neu
  GUTER=$(digest gut)
  antwortet() {
    regel statt 'kern-update naechster' "$1"
    skript 1
    log_sagt 'nicht die erwartete Form'
    [ ! -e "$SCHRITT" ] || fehler 'aus einer falschen Antwort entstand ein Update'
    if grep -q "$(printf '\033')" /smoke/log; then fehler 'Steuerzeichen aus dem Container stehen im Log'; fi
  }
  antwortet "echo '1 2.91.0 sha256:abc'"
  antwortet "echo '1 2.91.0 sha256:$(printf 'AB%.0s' $(seq 1 32))'"
  antwortet "echo '1 2.91.0 latest'"
  antwortet "echo '1 2.91.0 ghcr.io/fremd/cockpit@$GUTER'"
  antwortet "echo '1 2.91.0 $GUTER; touch /smoke/kanarienvogel'"
  antwortet "echo '1 \$(touch\${IFS}/smoke/kanarienvogel) $GUTER'"
  antwortet "echo '-1 2.91.0 $GUTER'"
  antwortet "echo '01 2.91.0 $GUTER'"
  antwortet "echo '1 v2.91.0 $GUTER'"
  antwortet "echo '1  2.91.0 $GUTER'"
  antwortet "printf '1 2.91.0 $GUTER'"
  antwortet "printf '1 2.91.0 $GUTER\\n2 2.92.0 $GUTER\\n'"
  antwortet "printf '1 2.91.0 $GUTER\\n\\n'"
  antwortet "printf '1 2.91.0 $GUTER\\000\\n'"
  antwortet "printf '\\033]0;x\\007 2.91.0 $GUTER\\n'"
  antwortet "yes '1 2.91.0 $GUTER' | head -c 1500000"
  [ ! -e /smoke/kanarienvogel ] || fehler 'eine Antwort wurde ausgeführt'
  # Eine Antwort ohne Ende: abgeschnitten, nicht gespeichert.
  regel statt 'kern-update naechster' 'exec yes'
  skript 1
  [ "$(stat -c %s "$ZUSTAND/ausgabe")" -le 2097152 ] || fehler 'die Antwort ist nicht begrenzt'
  unveraendert
}

fall_kleinere_version() {
  neu
  beantragen "$(digest uralt)" 2.89.0
  skript 0
  gescheitert Version
  log_sagt 'nicht neuer'
  beantragen "$(digest gut)" 2.90.0
  skript 0
  gescheitert Version
  unveraendert
  sicherungen 0
}

fall_versionsvergleich() {
  # Die Funktionen ohne den Aufruf in der letzten Zeile.
  sed '$d' /smoke/cockpit-aktualisieren.sh >/smoke/funktionen
  while read -r LINKS ZEICHEN RECHTS; do
    IST='<='
    # shellcheck disable=SC2016
    if sh -c '. /smoke/funktionen; groesser "$1" "$2"' - "$LINKS" "$RECHTS"; then IST='>'; fi
    [ "$IST" = "$ZEICHEN" ] || fehler "$LINKS $IST $RECHTS"
  done <<'PAARE'
2.10.0 > 2.9.9
2.9.9 <= 2.10.0
3.0.0 > 2.99.99
2.1.1 > 2.1.0
2.1.0 <= 2.1.0
2.1.0 > 2.1.0-rc.1
2.1.0-rc.1 <= 2.1.0
2.1.0-rc.2 <= 2.1.0-rc.1
2.2.0-rc.1 > 2.1.0
99999999999999999999.0.0 > 99999999999999999998.0.0
PAARE
}

fall_grenze_je_tag() {
  neu
  beantragen "$(digest gut)" 2.91.0
  mkdir -p "$ZUSTAND"
  echo "$(date +%F) 5" >"$ZUSTAND/tag"
  skript 0
  log_sagt 'wartet bis morgen'
  hat_status freigegeben
  unveraendert
  echo '2020-01-01 5' >"$ZUSTAND/tag"
  skript 0
  hat_status erledigt
  [ "$(cat "$ZUSTAND/tag")" = "$(date +%F) 1" ] || fehler 'der Zähler beginnt nicht neu'
}

fall_einrichtung_falsch() {
  neu
  beantragen "$(digest gut)" 2.91.0
  cp "$STACK/compose.yaml" /smoke/compose.yaml
  abgelehnt() {
    skript 1
    log_sagt "$1"
    hat_status freigegeben
    [ ! -e "$SCHRITT" ] || fehler 'trotz falscher Einrichtung begann ein Update'
    cp /smoke/compose.yaml "$STACK/compose.yaml"
    cp /smoke/env-soll "$ENVDATEI"
    chmod 600 /etc/cockpit-aktualisieren.conf
    chmod 755 /usr/local/sbin/cockpit-sichern
  }
  # Eine fest eingetragene Stelle, die zufällig denselben Digest nennt.
  sed -i "s#image: $REPO@.*#image: $REPO@$(digest alt)#" "$STACK/compose.yaml"
  abgelehnt 'nicht überall aus der .env'
  sed -i "s#COCKPIT_IMAGE_DIGEST: .*#COCKPIT_IMAGE_DIGEST: $(digest alt)#" "$STACK/compose.yaml"
  abgelehnt 'nicht überall aus der .env'
  # Der Installer läuft, die Konfiguration kennt ihn nicht.
  sed -i 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=installer/' "$ENVDATEI"
  abgelehnt 'nicht überall aus der .env'
  printf '\nCOCKPIT_IMAGE_DIGEST=%s\n' "$(digest gut)" >>"$ENVDATEI"
  abgelehnt 'genau eine Zeile'
  sed -i "s/^COCKPIT_IMAGE_DIGEST=.*/COCKPIT_IMAGE_DIGEST=$(digest gut)/" "$ENVDATEI"
  abgelehnt 'stammt nicht aus dem Digest der .env'
  chmod 666 /etc/cockpit-aktualisieren.conf
  abgelehnt 'nicht nur root'
  chmod 775 /usr/local/sbin/cockpit-sichern
  abgelehnt SICHERUNG_BEFEHL
  chown 1000:1000 "$ENVDATEI"
  chmod 640 "$ENVDATEI"
  unveraendert
}

fall_von_hand_eingegriffen() {
  neu
  beantragen "$(digest startnicht)" 2.93.0
  regel nach 'up -d --no-deps cockpit' "$ABBRUCH"
  unterbrochen
  sed -i "s/^COCKPIT_IMAGE_DIGEST=.*/COCKPIT_IMAGE_DIGEST=$(digest gut)/" "$ENVDATEI"
  skript 0
  gescheitert gestartet
  log_sagt 'ein anderer Digest'
  env_nennt "$(digest gut)"
  ohne_rest

  # Eine beschädigte Schrittdatei: nichts tun, sagen warum.
  echo 'antrag=1; reboot' >"$SCHRITT"
  skript 1
  log_sagt beschädigt
  env_nennt "$(digest gut)"
}

# Für eine Aktion. Weist die Datenbank das SQL ab, wäre der Fall wertlos: `skript` meldet es.
in_datenbank() { printf '{ /usr/local/bin/docker exec %s-db-1 psql -h 127.0.0.1 -U cockpit -d cockpit -v ON_ERROR_STOP=1 -qAtc "%s" || touch /smoke/sql-scheiterte; }' "$NAME" "$1"; }

# Ein gekapertes Cockpit: Statt des Server-Kommandos antwortet im laufenden Container <javascript>.
gekapert() { printf '%s\n' "$1" | docker exec -i -u 0 "$NAME-cockpit-1" sh -c 'cat >dist/cli/index.js'; }

# So viele Prozesse des Server-Kommandos laufen noch im Cockpit.
kommandos_im_cockpit() { docker top "$NAME-cockpit-1" | grep -c 'dist/cli/index.js' || true; }

fall_exec_haengt_im_container() {
  neu
  grenze ZEIT_KURZ 9
  beantragen "$(digest gut)" 2.91.0
  # Eine fremde Sperre: Das Kommando gibt selbst auf.
  sql 'BEGIN; LOCK TABLE cockpit.eingriff IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(40)' >/dev/null 2>&1 &
  SPERRE=$!
  sleep 1
  skript 1
  sleep 6
  [ "$(kommandos_im_cockpit)" -eq 0 ] || fehler 'nach der Zeitgrenze wartet das Kommando im Cockpit weiter auf die Datenbank'
  sql "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(40)%' AND pid <> pg_backend_pid()" postgres >/dev/null
  wait "$SPERRE" || true
  hat_status freigegeben

  # Ein Prozess, der nie endet und TERM ignoriert.
  gekapert "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"
  for _ in 1 2; do skript 1; done
  sleep 6
  [ "$(kommandos_im_cockpit)" -eq 0 ] || fehler 'nach der Zeitgrenze läuft das Kommando im Cockpit weiter'
  unveraendert
}

fall_start_kommt_verspaetet() {
  neu
  beantragen "$(digest gut)" 2.91.0
  # Der Start eines früheren Laufs kommt erst jetzt in der Datenbank an.
  regel vor 'kern-update start' "$(in_datenbank "UPDATE cockpit.eingriff SET status = 'laeuft' WHERE id = $ANTRAG")"
  skript 0
  gescheitert Platz
  unveraendert
  sicherungen 0

  # Dasselbe, und der Status ist gerade nicht lesbar: Die Schrittdatei bleibt.
  neu
  beantragen "$(digest gut)" 2.91.0
  regel vor 'kern-update start' "$(in_datenbank "UPDATE cockpit.eingriff SET status = 'laeuft' WHERE id = $ANTRAG"); printf 'immer\nkern-update status\n' >/smoke/regel; echo 'exit 1' >/smoke/aktion"
  skript 1
  [ -f "$SCHRITT" ] || fehler 'der Antrag läuft, und die Schrittdatei ist weg'
  rm /smoke/regel
  skript 0
  gescheitert Platz
  unveraendert
}

fall_erfundener_antrag() {
  # Das laufende Cockpit nennt einen Antrag, den es nicht gibt, und bestätigt jeden Schritt.
  for FALSCH in 999999 4294967296; do
    neu
    gekapert "const [, , , was] = process.argv; if (was === 'naechster') console.log('$FALSCH 2.91.0 $(digest gut)'); if (was === 'status') console.log('laeuft');"
    skript 1
    sicherungen 0
    [ ! -e "$SCHRITT" ] || fehler 'ein erfundener Antrag hält das Skript auf'
    unveraendert
  done

  # Die Datenbank kennt den Antrag nicht mehr: vor und nach dem ersten Eingriff.
  neu
  beantragen "$(digest gut)" 2.91.0
  regel nach 'kern-update start' "$ABBRUCH"
  unterbrochen
  sed -i 's/^antrag=.*/antrag=999999/' "$SCHRITT"
  skript 0
  log_sagt 'gibt es in der Datenbank nicht'
  unveraendert

  neu installer
  beantragen "$(digest startnicht)" 2.93.0
  regel nach 'up -d --no-deps cockpit' "$ABBRUCH"
  unterbrochen
  sed -i 's/^antrag=.*/antrag=999999/' "$SCHRITT"
  skript 0
  log_sagt 'gibt es in der Datenbank nicht'
  laeuft_mit alt
}

fall_altes_image_meldet_nicht() {
  neu installer
  beantragen "$(digest startnicht)" 2.93.0
  regel immer 'kern-update fehlgeschlagen' "[ \"\${COCKPIT_IMAGE_DIGEST:-}\" != $(digest alt) ]"
  skript 0
  gescheitert gestartet
  laeuft_mit alt
}

fall_up_haengt_mittendrin() {
  neu
  grenze ZEIT_CONTAINER 25
  beantragen "$(digest gut)" 2.91.0
  # Das echte `up` legt den neuen Container an und entfernt den alten. Vor dem Start bleibt es hängen.
  # shellcheck disable=SC2016
  regel statt 'up -d --no-deps cockpit' '/usr/local/bin/docker "$@" --no-start && touch /smoke/angehalten
exec sleep 600'
  rm -f /smoke/angehalten
  skript 0
  [ -f /smoke/angehalten ] || fehler 'das up lief nicht bis zum neuen Container'
  if docker inspect "${ALTER_CONTAINER%% *}" >/dev/null 2>&1; then fehler 'der alte Container war beim Hänger noch da'; fi
  gescheitert gestartet
  laeuft_mit alt
}

fall_altes_cockpit_antwortet_nicht() {
  neu
  grenze ZEIT_GESUND 3
  beantragen "$(digest startnicht)" 2.93.0
  regel immer 'http://127.0.0.1:3000/gesund' 'exit 1'
  skript 1
  gescheitert gestartet
  log_sagt 'antwortet aber'
  laeuft_mit alt
}

fall_log_des_fehlstarts() {
  neu
  beantragen "$(digest startnicht)" 2.93.0
  regel statt 'logs --no-color' 'exit 1'
  skript 0
  log_sagt 'Sein Log ließ sich nicht sichern'
  if grep -q 'letzter-fehlstart.log' /smoke/log; then fehler 'das Skript nennt ein Log, das es nicht gibt'; fi
  neu
  beantragen "$(digest startnicht)" 2.93.0
  skript 0
  log_sagt "$ZUSTAND/letzter-fehlstart.log"
  [ -f "$ZUSTAND/letzter-fehlstart.log" ] || fehler 'das genannte Log fehlt'
}

fall_erledigt_ohne_neuen_stand() {
  neu
  beantragen "$(digest gut)" 2.91.0
  # Mit einem erfundenen Beleg, sonst weist die Datenbank `erledigt` ab.
  regel vor 'kern-update fehlgeschlagen' "$(in_datenbank "UPDATE cockpit.instanz SET version = '2.91.0', digest = '$(digest gut)'; UPDATE cockpit.eingriff SET status = 'erledigt' WHERE id = $ANTRAG")"
  echo 1 >/smoke/sicherung-code
  skript 0
  log_sagt 'obwohl der neue Digest nicht in der .env steht'
  if grep -q 'läuft mit Version' /smoke/log; then fehler 'das Skript meldet einen Erfolg, den es nicht gab'; fi
  unveraendert

  # Erledigt, aber der neue Container ist seitdem verschwunden.
  neu installer
  beantragen "$(digest gut)" 2.91.0
  regel nach 'up -d --no-deps cockpit' "$ABBRUCH"
  unterbrochen
  warten_auf sh -c "[ \"\$($(in_datenbank "SELECT status FROM cockpit.eingriff WHERE id = $ANTRAG"))\" = erledigt ]" || fehler 'das neue Cockpit bestätigt sich nicht'
  docker rm -f "$NAME-cockpit-1" >/dev/null
  skript 0
  laeuft_mit gut
}

fall_ausgabe_der_sicherung() {
  neu
  beantragen "$(digest gut)" 2.91.0
  # shellcheck disable=SC2016
  printf '%s\n' '#!/bin/sh' 'yes "$(printf "\033[31mrot %0400d" 0)" | head -c 5000000' 'echo Ende >&2' 'exit 1' >/usr/local/sbin/cockpit-sichern
  skript 0
  gescheitert Sicherung
  log_sagt Ende
  if grep -q "$(printf '\033')" /smoke/log; then fehler 'Steuerzeichen der Sicherung stehen im Log'; fi
  [ "$(stat -c %s /smoke/log)" -lt 10000 ] || fehler 'die Ausgabe der Sicherung ist nicht begrenzt'
  unveraendert
}

fall_andere_compose_datei() {
  neu
  cp "$STACK/compose.yaml" "$STACK/andere.yaml"
  docker compose --project-directory "$STACK" -f "$STACK/andere.yaml" up -d --no-deps --force-recreate cockpit 2>/smoke/dc
  # Auch ohne Antrag: Keine Ausgabe hieße, alles stimmt.
  skript 1
  log_sagt 'anderen Compose-Dateien'
  rm "$STACK/andere.yaml"
}

# Die Datenbank kommt während eines Updates aus einer Sicherung von davor: Der Antrag steht wieder am Anfang, der neue Stand läuft schon.
fall_datenbank_zurueckgespielt() {
  for WIEDER in freigegeben beantragt; do
    neu
    beantragen "$(digest gut)" 2.91.0
    [ "$WIEDER" = freigegeben ] || {
      sql "UPDATE cockpit.eingriff SET status = 'zurueckgezogen' WHERE id = $ANTRAG"
      ANTRAG=$(sql "INSERT INTO cockpit.eingriff (art, ziel_digest, digest_vorher, beantragt_von, freigabe_modus) VALUES ('cockpit-image', '$(digest gut)', '$(digest alt)', 'smoke', 'direkt') RETURNING id")
    }
    docker exec "$NAME-db-1" pg_dump -h 127.0.0.1 -U cockpit -Fc -f /tmp/sicherung cockpit
    [ "$WIEDER" = freigegeben ] || sql "UPDATE cockpit.eingriff SET status = 'freigegeben', ziel_version = '2.91.0' WHERE id = $ANTRAG"
    regel nach 'up -d --no-deps cockpit' "$ABBRUCH"
    unterbrochen
    dc stop cockpit
    sql 'DROP DATABASE cockpit WITH (FORCE)' postgres
    sql 'CREATE DATABASE cockpit' postgres
    docker exec "$NAME-db-1" pg_restore -h 127.0.0.1 -U cockpit --exit-on-error -d cockpit /tmp/sicherung
    hat_status "$WIEDER"
    env_nennt "$(digest gut)"

    skript 0
    log_sagt 'steht wieder auf'
    hat_status "$WIEDER"
    laeuft_mit alt
    skript 0
    if [ "$WIEDER" = freigegeben ]; then
      hat_status erledigt
      laeuft_mit gut
    else
      [ ! -s /smoke/log ] || fehler 'ohne Freigabe tut der Lauf danach etwas'
      laeuft_mit alt
    fi
  done
}

# Das Beispiel aus der Doku, mit den Namen dieses Stacks.
fall_sicherung_aus_der_doku() {
  neu
  ABLAGE=/var/backups/cockpit
  rm -rf "$ABLAGE"
  awk '/^   #!\/bin\/sh$/ { an = 1 } an && /^   ```$/ { exit } an { sub(/^   /, ""); print }' /smoke/installation.md |
    sed -e "s/<kuerzel>/$NAME/" -e 's/<postgres-dienst>/db/' -e 's/<datenbank>/cockpit/' -e 's/-U postgres/-U cockpit/' >/usr/local/sbin/cockpit-sichern
  grep -q pg_dump /usr/local/sbin/cockpit-sichern || fehler 'das Beispiel steht nicht mehr in der Doku'
  if grep -q '<[a-z]*>' /usr/local/sbin/cockpit-sichern; then fehler 'im Beispiel steht ein unbekannter Platzhalter'; fi
  mkdir -p "$ABLAGE"
  touch "$ABLAGE/2020-01-01-000000.dump.teil"
  # Zwanzig Tage mit je einer Sicherung, dann zwölf an einem Tag.
  for NUMMER in $(seq -w 1 20); do touch "$ABLAGE/2020-02-$NUMMER-000000.sql" "$ABLAGE/2020-02-$NUMMER-000000.dump"; done
  for NUMMER in $(seq -w 1 12); do touch "$ABLAGE/2020-03-01-${NUMMER}0000.sql" "$ABLAGE/2020-03-01-${NUMMER}0000.dump"; done
  beantragen "$(digest gut)" 2.91.0
  skript 0
  hat_status erledigt
  laeuft_mit gut
  NEUESTE=$(find "$ABLAGE" -name '*.dump' | sort | tail -n 1)
  docker exec -i "$NAME-db-1" pg_restore -f - <"$NEUESTE" | grep -q 'eingriff' || fehler 'die Sicherung ist nicht lesbar'
  grep -q 'CREATE ROLE' "${NEUESTE%.dump}.sql" || fehler 'die Rollen fehlen in der Sicherung'
  [ "$(find "$ABLAGE" -name '*.teil' | wc -l)" -eq 0 ] || fehler 'der Rest einer abgebrochenen Sicherung bleibt liegen'
  # Die neueste und neun vom 1. März sind die letzten zehn. Dazu je eine von zwölf Tagen im Februar: zusammen 14 Tage.
  { echo "${NEUESTE%.dump}"; seq -f "$ABLAGE/2020-03-01-%02g0000" 4 12; seq -f "$ABLAGE/2020-02-%02g-000000" 9 20; } | sort >/smoke/soll
  for ENDUNG in sql dump; do
    find "$ABLAGE" -name "*.$ENDUNG" | sed "s/\.$ENDUNG\$//" | sort | cmp -s - /smoke/soll || fehler "es bleiben nicht die richtigen Sicherungen (.$ENDUNG)"
  done

  # Von außen beendet: kein Rest.
  regel statt 'pg_dump -U' 'echo halb; exec sleep 600'
  CODE=0
  PATH=/usr/local/sbin:$PATH timeout -k 10 5 cockpit-sichern >/dev/null 2>&1 || CODE=$?
  [ -f /smoke/regel.benutzt ] && [ "$CODE" -ne 0 ] || fehler 'die Sicherung wurde nicht abgebrochen'
  [ "$(find "$ABLAGE" -name '*.teil' | wc -l)" -eq 0 ] || fehler 'nach TERM bleibt eine halbe Sicherung liegen'

  # Zu wenig Platz für eine zweite von der Größe der letzten.
  printf '%s\n' '#!/bin/sh' 'echo Kopf' 'echo "x 1 1 512001 1% /"' >/usr/local/sbin/df
  chmod 755 /usr/local/sbin/df
  CODE=0
  PATH=/usr/local/sbin:$PATH cockpit-sichern >/smoke/log 2>&1 || CODE=$?
  rm /usr/local/sbin/df
  [ "$CODE" -ne 0 ] || fehler 'die Sicherung läuft trotz zu wenig Platz'
  log_sagt 'Zu wenig Platz'
  rm -rf "$ABLAGE"
}

FAELLE='gelingt_mit_installer gelingt_ohne_installer sicherung_scheitert image_fehlt image_mit_anderer_version migration_scheitert startet_nicht
meldet_sich_lauscht_nicht abbruch_vor_start abbruch_nach_schritt_3 abbruch_vor_migration abbruch_nach_schritt_5 abbruch_nach_schritt_5_und_erledigt
erledigt_im_letzten_moment abbruch_nach_schritt_7 rueckzug datenbank_faellt_aus docker_haengt zu_wenig_platz falsche_antworten kleinere_version versionsvergleich grenze_je_tag
einrichtung_falsch von_hand_eingegriffen
exec_haengt_im_container start_kommt_verspaetet erfundener_antrag altes_image_meldet_nicht up_haengt_mittendrin altes_cockpit_antwortet_nicht
log_des_fehlstarts erledigt_ohne_neuen_stand ausgabe_der_sicherung andere_compose_datei datenbank_zurueckgespielt sicherung_aus_der_doku'

innen() {
  # Der Test selbst nimmt immer das echte `docker`; das Skript unter Test setzt seinen eigenen PATH.
  PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
  stack_anlegen
  # shellcheck disable=SC2086
  [ "$#" -gt 0 ] || set -- $FAELLE
  for FALL in "$@"; do
    BEGINN=$(date +%s)
    "fall_$FALL"
    # Nach jedem Fall: Datenbank und Nachbar laufen seit dem Anfang ununterbrochen.
    unberuehrt | cmp -s - /smoke/unberuehrt || fehler "$FALL: Datenbank oder Nachbardienst wurden angefasst"
    echo "OK $FALL ($(($(date +%s) - BEGINN)) s)"
  done
  echo 'SMOKE-TEST BESTANDEN'
}

# In einer Zeile mit `exit`: So darf die Datei während des Laufs geändert werden.
if [ -n "${SMOKE_INNEN:-}" ]; then innen "$@"; else aussen "$@"; fi; exit
