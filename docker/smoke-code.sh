#!/bin/sh
# Smoke-Test für Module mit eigenem Code (COPI-261), im echten Image: Cockpit mit Aufseher und Installer in zwei Containern, dazwischen das
# Volume, das nur der Installer beschreibt.
#
#   1. Auf einer leeren Datenbank `migrieren`, die Rollen des Installers, dann das Cockpit mit dem Volume `:ro`.
#   2. `smoke-code.mjs`: der leere Stand, ein Modul mit Code über die Oberfläche installieren, seine Seite angemeldet lesen und ein
#      Formular senden, eine kaputte Version zurücknehmen, ein Modul ohne Code ohne Neustart.
#   3. Das Cockpit kann das Volume nicht beschreiben und hat keinen Docker-Socket.
#
# GitHub ist nachgebaut, die Pakete kommen nicht aus dem Netz. Im Image steht noch kein Herausgeber-Schlüssel, und einen Schalter, der
# einen nachreicht, gibt es bewusst nicht: Die Pakete laufen als fremde Quelle über `COCKPIT_FREMDER_CODE`. Die gültige Signatur der
# eigenen Quelle prüfen die Tests.
#
# Netz, Datenbank und Volume legt das Skript selbst an und entfernt sie wieder; es braucht keinen Port. Lokal wie in der CI:
#   sh docker/smoke-code.sh <image>
# `SMOKE_NAME` (optional) ist der Anfang aller Namen. Dauer knapp zwei Minuten: Nach dem Umschalten und nach der Rücknahme
# beobachtet der Installer das Cockpit je 45 Sekunden.
set -eu

IMAGE=${1:?Nutzung: smoke-code.sh <image>}
NAME=${SMOKE_NAME:-cockpit-smoke-code-$$}
ORDNER=$(cd "$(dirname "$0")" && pwd)
LOG=$(mktemp)
zufall() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
DB_PASSWORT=$(zufall)
SECRET=$(zufall)
DB="postgres://cockpit:$DB_PASSWORT@$NAME-db:5432/cockpit"
INSTALLER_URL="postgres://smoke_installer:$(zufall)@$NAME-db:5432/cockpit"
LESER_URL="postgres://smoke_leser:$(zufall)@$NAME-db:5432/cockpit"
FREMDER_CODE=beispiel/smokecode

ende() {
  docker rm -f "$NAME" "$NAME-installer" "$NAME-db" >/dev/null 2>&1 || true
  docker volume rm "$NAME-module" >/dev/null 2>&1 || true
  docker network rm "$NAME" >/dev/null 2>&1 || true
  rm -f "$LOG" "$LOG.sql"
}
trap ende EXIT
trap 'exit 1' INT TERM

fehler() {
  echo "SMOKE-TEST FEHLGESCHLAGEN: $1" >&2
  echo "--- Ausgabe ---" >&2
  cat "$LOG" >&2 || true
  echo "--- Cockpit ---" >&2
  docker logs --tail 40 "$NAME" >&2 2>&1 || true
  exit 1
}

# Wartet bis zu 60 Sekunden auf ein Kommando.
warten_auf() {
  ZEIT=0
  until "$@" >/dev/null 2>&1; do
    ZEIT=$((ZEIT + 1))
    [ "$ZEIT" -lt 60 ] || return 1
    sleep 1
  done
}

im_installer() {
  docker run -i --rm --name "$NAME-installer" --network "$NAME" -v "$NAME-module:/module" \
    -v "$ORDNER/smoke-hilfen.mjs:/app/smoke-hilfen.mjs:ro" -v "$ORDNER/smoke-installer.mjs:/app/smoke-installer.mjs:ro" \
    -v "$ORDNER/smoke-code.mjs:/app/smoke-code.mjs:ro" -e NODE_ENV=production -e DATABASE_URL="$DB" -e COCKPIT_INSTALLER_URL="$INSTALLER_URL" \
    -e COCKPIT_LESER_URL="$LESER_URL" -e COCKPIT_FREMDER_CODE="$FREMDER_CODE" -e COCKPIT_MODULVERZEICHNIS=/module \
    -e BETTER_AUTH_SECRET="$SECRET" -e SMOKE_COCKPIT="http://$NAME:3000" "$IMAGE" "$@"
}

echo "1. Datenbank, Schema, Rollen und Cockpit"
docker network create "$NAME" >/dev/null
docker volume create "$NAME-module" >/dev/null
docker run -d --name "$NAME-db" --network "$NAME" -e POSTGRES_USER=cockpit -e POSTGRES_PASSWORD="$DB_PASSWORT" -e POSTGRES_DB=cockpit --tmpfs /var/lib/postgresql/data \
  postgres:16-alpine -c fsync=off >/dev/null
# Über TCP: Am Socket meldet sich schon der Hilfsserver der Erstinitialisierung.
warten_auf docker exec "$NAME-db" pg_isready -h 127.0.0.1 -U cockpit -d cockpit || fehler "die Datenbank startet nicht"
im_installer node dist/cli/index.js migrieren >"$LOG" 2>&1 || fehler "migrieren scheiterte"
im_installer node dist/cli/index.js installer-sql >"$LOG.sql" 2>"$LOG" || fehler "installer-sql scheiterte"
im_installer node smoke-installer.mjs einrichten <"$LOG.sql" >"$LOG" 2>&1 || fehler "die Rollen ließen sich nicht anlegen"
docker run -d --name "$NAME" --network "$NAME" -v "$NAME-module:/module:ro" -e NODE_ENV=production -e DATABASE_URL="$DB" \
  -e BETTER_AUTH_SECRET="$SECRET" -e COCKPIT_LESER_URL="$LESER_URL" -e COCKPIT_FREMDER_CODE="$FREMDER_CODE" \
  -e COCKPIT_MODULVERZEICHNIS=/module "$IMAGE" >/dev/null
warten_auf docker exec "$NAME" wget -qO- http://127.0.0.1:3000/gesund || fehler "das Cockpit antwortet nicht"

echo "2. Module mit und ohne Code"
im_installer node smoke-code.mjs >"$LOG" 2>&1 || fehler "der Durchlauf scheiterte"
grep -E '^(OK|   Grund:)' "$LOG" | sed 's/^/   /'

echo "3. Das Volume ist im Cockpit nur lesbar, ein Docker-Socket fehlt"
docker exec "$NAME" test -r /module/stand.json >"$LOG" 2>&1 || fehler "das Cockpit kann den Stand nicht lesen"
for NUTZER in cockpit root; do
  if docker exec -u "$NUTZER" "$NAME" touch /module/probe >"$LOG" 2>&1; then fehler "$NUTZER kann das Volume im Cockpit beschreiben"; fi
  grep -q "Read-only file system" "$LOG" || fehler "unerwarteter Grund beim Schreiben als $NUTZER"
done
if docker exec "$NAME" test -e /var/run/docker.sock; then fehler "das Cockpit hat einen Docker-Socket"; fi
echo "SMOKE-TEST BESTANDEN"
