#!/bin/sh
# Führt freigegebene Cockpit-Updates auf einem Server mit Docker Compose aus (COPI-261). Läuft als root aus cron, alle zwei Minuten;
# Einrichten und Rückweg: docs/installation.md, Abschnitte 8 und 9. Nie zusammen mit dem Admin-Agenten für dieselbe Instanz.
#
#   sh cockpit-aktualisieren.sh        ohne Ausgabe: Die Einrichtung stimmt, und es gibt nichts zu tun
#
# Das Cockpit bekommt dafür nichts, auch keinen Docker-Socket: Es schreibt nur seinen Antrag in die Datenbank, dieses Skript holt ihn ab.
# Was aus einem Container oder der Datenbank kommt, gilt als fremd. Es wird auf seine Form geprüft, nie als Befehl gelesen und nur
# bereinigt ins Log geschrieben. Ein gekapertes Cockpit kann damit höchstens eine höhere, veröffentlichte Version aus dem festen Repo
# unten auslösen, wenige Male am Tag, oder sein eigenes Update verhindern. Ob ein Antrag wirklich begonnen hat, sagt deshalb nicht das
# laufende Cockpit, sondern die Datenbank über einen eigenen Container mit dem bisherigen Image.
#
# Ein Lauf: Antrag holen, prüfen, `start`, Platz prüfen, sichern, Image laden, Installer anhalten, Digest in der `.env` ändern, migrieren,
# starten, auf `erledigt` warten. Geht etwas schief: `fehlgeschlagen` melden, dann den alten Digest wieder eintragen und starten. Die
# Datenbank geht nie zurück. Vor `start` entsteht die Schrittdatei; bricht ein Lauf ab, bringt der nächste ihn anhand des Status in der
# Datenbank zu Ende. Ist der nicht lesbar, ändert er nichts und versucht es später wieder.
#
# Braucht nur, was Debian und Ubuntu mitbringen, und Docker mit dem Compose-Plugin.
set -u

REPO=ghcr.io/stefan39/cockpit
KONFIGURATION=/etc/cockpit-aktualisieren.conf
ZUSTAND=/var/lib/cockpit-aktualisieren
ANTRAEGE_JE_TAG=5
MIN_PLATZ_MB=2048
MIN_SPEICHER_MB=400
# Zeitgrenzen in Sekunden.
ZEIT_KURZ=60
ZEIT_CONTAINER=300
ZEIT_LADEN=900
ZEIT_SICHERUNG=1800
ZEIT_MIGRATION=900
ZEIT_ERLEDIGT=180
ZEIT_GESUND=60

PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
LC_ALL=C
HOME=${HOME:-/root}
export PATH LC_ALL HOME
# Aus der Umgebung des Aufrufers gälten sie vor der `.env`.
unset COCKPIT_IMAGE_DIGEST COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES DOCKER_HOST DOCKER_CONTEXT
umask 077

SCHRITT=$ZUSTAND/schritt
AUS=$ZUSTAND/ausgabe
FEHLER=$ZUSTAND/fehler
VERSION='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?'
DIGEST='sha256:[0-9a-f]{64}'
NUMMER='[1-9][0-9]{0,9}'
NUMMER_MAX=2147483647
ZEILENENDE='
'

melden() { printf '%s\n' "$*"; }

# Die letzten Zeilen der Fehlerausgabe, ohne Steuerzeichen: Sie kann aus einem Container kommen.
fehler_zeigen() { tail -n 15 "$FEHLER" | tr -c '\n\040-\176' '?' | cut -c 1-300 | sed 's/^/    /'; }

# passt <muster> <wert>: der ganze Wert, eine Zeile.
passt() {
  case $2 in *"$ZEILENENDE"*) return 1 ;; esac
  printf '%s\n' "$2" | grep -Eqx -- "$1"
}

# Die Nummer eines Antrags passt in eine `int` der Datenbank; eine größere kann es dort nicht geben.
ist_nummer() { passt "$NUMMER" "$1" && [ "$1" -le "$NUMMER_MAX" ]; }

# Eine Datei, die nur root ändern kann. Beim Ordner darf die Gruppe schreiben: Debian gibt /usr/local der Gruppe `staff`.
nur_root() {
  [ -n "$(find "$1" -maxdepth 0 -type f -user 0 ! -perm /022 2>/dev/null)" ] &&
    [ -n "$(find "$(dirname "$1")" -maxdepth 0 -type d -user 0 ! -perm /002 2>/dev/null)" ]
}

# lauf <sekunden> <befehl ...>: mit Zeitgrenze, die Ausgabe in Dateien und auf 2 MB begrenzt.
lauf() {
  GRENZE=$1
  shift
  (
    ulimit -f 4096
    exec timeout -k 10 "$GRENZE" "$@"
  ) >"$AUS" 2>"$FEHLER" </dev/null
}

compose() {
  GRENZE=$1
  shift
  lauf "$GRENZE" docker compose --project-directory "$COMPOSE_ORDNER" -f "$COMPOSE_ORDNER/$COMPOSE_DATEI" --env-file "$UMGEBUNG" "$@"
}

# --- Konfiguration ---------------------------------------------------------------------------------------------------------------------

# Gelesen, nie ausgeführt. Jeder Name höchstens einmal.
konf() {
  [ "$(grep -c "^$1=" "$KONFIGURATION")" -le 1 ] || return 1
  sed -n "s/^$1=//p" "$KONFIGURATION" | sed 's/[[:space:]]*$//; s/^"\(.*\)"$/\1/'
}

konfiguration_lesen() {
  nur_root "$KONFIGURATION" || { melden "$KONFIGURATION fehlt, oder nicht nur root darf sie ändern."; return 1; }
  if grep -Evq '^([[:space:]]*(#.*)?|(COMPOSE_ORDNER|COMPOSE_DATEI|DIENST|INSTALLER_DIENST|SICHERUNG_BEFEHL)=.*)$' "$KONFIGURATION"; then
    melden "$KONFIGURATION enthält eine unbekannte Zeile."
    return 1
  fi
  if ! { COMPOSE_ORDNER=$(konf COMPOSE_ORDNER) && COMPOSE_DATEI=$(konf COMPOSE_DATEI) && DIENST=$(konf DIENST) &&
    INSTALLER_DIENST=$(konf INSTALLER_DIENST) && SICHERUNG_BEFEHL=$(konf SICHERUNG_BEFEHL); }; then
    melden "$KONFIGURATION nennt einen Wert doppelt."
    return 1
  fi
  COMPOSE_ORDNER=${COMPOSE_ORDNER%/}
  UMGEBUNG=$COMPOSE_ORDNER/.env
  passt '/.+' "$COMPOSE_ORDNER" && [ -d "$COMPOSE_ORDNER" ] || { melden 'COMPOSE_ORDNER ist kein Ordner mit vollem Pfad.'; return 1; }
  passt '[A-Za-z0-9_][A-Za-z0-9._-]*' "$COMPOSE_DATEI" && [ -f "$COMPOSE_ORDNER/$COMPOSE_DATEI" ] ||
    { melden 'COMPOSE_DATEI ist kein Dateiname in COMPOSE_ORDNER.'; return 1; }
  passt '[A-Za-z0-9_][A-Za-z0-9._-]*' "$DIENST" || { melden 'DIENST ist kein Dienstname.'; return 1; }
  passt '([A-Za-z0-9_][A-Za-z0-9._-]*)?' "$INSTALLER_DIENST" || { melden 'INSTALLER_DIENST ist kein Dienstname.'; return 1; }
  if ! { passt '/.+' "$SICHERUNG_BEFEHL" && [ -x "$SICHERUNG_BEFEHL" ] && nur_root "$SICHERUNG_BEFEHL"; }; then
    melden 'SICHERUNG_BEFEHL ist kein ausführbares Skript mit vollem Pfad, das nur root ändern kann.'
    return 1
  fi
  [ -f "$UMGEBUNG" ] && [ ! -L "$UMGEBUNG" ] || { melden "$UMGEBUNG fehlt oder ist ein Link."; return 1; }
  HELFER=$(basename "$COMPOSE_ORDNER" | tr -cd 'A-Za-z0-9_.-')
  HELFER=cockpit-aktualisieren-$HELFER
}

# --- Digest in der `.env` --------------------------------------------------------------------------------------------------------------

env_digest() {
  [ "$(grep -aEc '^[[:space:]]*(export[[:space:]]+)?COCKPIT_IMAGE_DIGEST[[:space:]]*[=:]' "$UMGEBUNG")" = 1 ] || return 1
  WERT=$(sed -n 's/^COCKPIT_IMAGE_DIGEST=//p' "$UMGEBUNG" | tr -d "\"'\r")
  passt "$DIGEST" "$WERT" && printf '%s\n' "$WERT"
}

# Nur die eine Zeile ändert sich. Umbenannt wird erst die fertige Datei: Ein Abbruch hinterlässt die alte oder die neue, nie eine halbe.
env_setzen() {
  NEUE=$(mktemp "$UMGEBUNG.cockpit-aktualisieren.XXXXXX") || return 1
  if cp --preserve=all -- "$UMGEBUNG" "$NEUE" && sed "s/^COCKPIT_IMAGE_DIGEST=.*\$/COCKPIT_IMAGE_DIGEST=$1/" "$UMGEBUNG" >"$NEUE" && sync "$NEUE" &&
    mv -f -- "$NEUE" "$UMGEBUNG"; then
    sync "$COMPOSE_ORDNER"
    return 0
  fi
  rm -f -- "$NEUE"
  return 1
}

# Welche Dienste genau <digest> bekommen, eine Zeile je Fundstelle. `config` gibt auch Passwörter aus: nur durch die Pipe, nie in eine Datei.
dienste_mit() {
  timeout -k 10 "$ZEIT_KURZ" docker compose --project-directory "$COMPOSE_ORDNER" -f "$COMPOSE_ORDNER/$COMPOSE_DATEI" --env-file "$UMGEBUNG" config \
    2>/dev/null </dev/null | tr -d "\"'" | awk -v bild="$REPO@$1" -v digest="$1" '
      /^[^ ]/ { dienste = ($0 == "services:") }
      dienste && /^  [^ ]/ { name = substr($0, 3); sub(/:$/, "", name) }
      dienste && /^    image: / && $2 == bild { print name, "image" }
      dienste && /^      COCKPIT_IMAGE_DIGEST: / && $2 == digest { print name, "umgebung" }' | sort
}

# Alle Stellen folgen der `.env`: beide `image:`-Zeilen und die Selbstmeldung. Eine fest eingetragene bliebe beim Update stehen.
compose_folgt() {
  SOLL=$({
    printf '%s image\n%s umgebung\n' "$DIENST" "$DIENST"
    [ -z "$INSTALLER_DIENST" ] || printf '%s image\n' "$INSTALLER_DIENST"
  } | sort)
  [ "$(dienste_mit "$1")" = "$SOLL" ]
}

einrichtung_pruefen() {
  STAND=$(env_digest) || { melden "$UMGEBUNG braucht genau eine Zeile COCKPIT_IMAGE_DIGEST=sha256:…"; return 1; }
  PROBE=sha256:$(printf '%064d' 0)
  if compose_folgt "$STAND" && (
    COCKPIT_IMAGE_DIGEST=$PROBE
    export COCKPIT_IMAGE_DIGEST
    compose_folgt "$PROBE"
  ); then
    return 0
  fi
  melden "Die Compose-Datei nimmt den Digest nicht überall aus der .env, oder DIENST und INSTALLER_DIENST passen nicht zu ihr. Nötig sind"
  melden "image: $REPO@\${COCKPIT_IMAGE_DIGEST} bei beiden Diensten und COCKPIT_IMAGE_DIGEST in der Umgebung des Cockpits. Prüfen: docker compose config"
  return 1
}

# --- Schrittdatei: nur Daten -----------------------------------------------------------------------------------------------------------

# `grund` ist, was bei einem Abbruch an dieser Stelle gemeldet wird. Bis `laden` ist am laufenden Stand nichts geändert.
schritt_schreiben() {
  GRUND=$1
  printf 'antrag=%s\nversion=%s\nalt=%s\nneu=%s\ngrund=%s\n' "$ANTRAG" "$ZIEL" "$ALT" "$NEU" "$GRUND" >"$SCHRITT.neu" &&
    sync "$SCHRITT.neu" && mv -f "$SCHRITT.neu" "$SCHRITT" && sync "$ZUSTAND"
}

feld() { sed -n "s/^$1=//p" "$SCHRITT"; }

schritt_lesen() {
  ANTRAG=$(feld antrag) ZIEL=$(feld version) ALT=$(feld alt) NEU=$(feld neu) GRUND=$(feld grund)
  ist_nummer "$ANTRAG" && passt "$VERSION" "$ZIEL" && passt "$DIGEST" "$ALT" && passt "$DIGEST" "$NEU" &&
    passt 'version|platz|sicherung|laden|migration|start' "$GRUND"
}

schritt_loeschen() {
  rm -f "$SCHRITT"
  sync "$ZUSTAND"
}

unveraendert() { case $GRUND in migration | start) return 1 ;; esac }

# --- Antrag im Cockpit -----------------------------------------------------------------------------------------------------------------

# Im laufenden Container, mit einer zweiten, kürzeren Zeitgrenze darin: Endet nur `docker compose exec`, liefe der Prozess im Container
# weiter, und bei einer hängenden Datenbank käme alle zwei Minuten einer dazu.
im_container() {
  GRENZE=$1
  shift
  compose "$GRENZE" exec -T "$DIENST" timeout -k 5 $((GRENZE * 2 / 3)) "$@"
}

im_cockpit() {
  GRENZE=$1
  shift
  im_container "$GRENZE" node dist/cli/index.js kern-update "$@"
}

# Ein Kommando in einem eigenen Container mit dem Image <digest>, neben allem, was läuft. Der feste Name räumt auch einen Rest nach Zeitablauf weg.
im_image() {
  BILD=$1
  GRENZE=$2
  shift 2
  timeout -k 10 "$ZEIT_KURZ" docker rm -f "$HELFER" >/dev/null 2>&1 </dev/null
  (
    COCKPIT_IMAGE_DIGEST=$BILD
    export COCKPIT_IMAGE_DIGEST
    compose "$GRENZE" run --rm --no-deps -T --name "$HELFER" "$DIENST" node dist/cli/index.js "$@"
  )
  CODE=$?
  [ "$CODE" -eq 0 ] || timeout -k 10 "$ZEIT_KURZ" docker rm -f "$HELFER" >/dev/null 2>&1 </dev/null
  return "$CODE"
}

# Zuerst fragt das alte Image, denn das laufende Cockpit könnte lügen. Kann es nicht antworten (jeder Code außer 0, 3 und 4), kommt der
# Ersatz: Solange nichts geändert ist, das laufende Cockpit, dann kann eine falsche Antwort nichts anrichten, und auch bei voller Platte
# geht die Meldung hinaus. Danach das neue Image, sonst bliebe das Cockpit aus. Es gilt immer nur eine Meldung: Die Datenbank sperrt die Zeile.
kern_update() {
  im_image "$ALT" "$ZEIT_CONTAINER" kern-update "$@"
  CODE=$?
  case $CODE in 0 | 3 | 4) return "$CODE" ;; esac
  if unveraendert; then
    im_cockpit "$ZEIT_KURZ" "$@"
  else
    im_image "$NEU" "$ZEIT_CONTAINER" kern-update "$@"
  fi
}

# Nach `status`: das eine Wort, sonst nichts.
status_wort() {
  WORT=$(head -c 40 "$AUS")
  if passt 'beantragt|freigegeben|laeuft|erledigt|fehlgeschlagen|zurueckgezogen' "$WORT"; then printf '%s\n' "$WORT"; else printf 'unbekannt\n'; fi
}

# Der Status, `fehlt` ohne einen solchen Antrag, sonst `unbekannt`.
status_lesen() {
  kern_update status "$ANTRAG"
  case $? in
    0) status_wort ;;
    4) printf 'fehlt\n' ;;
    *) printf 'unbekannt\n' ;;
  esac
}

# --- Versionen -------------------------------------------------------------------------------------------------------------------------

# Die ins Image gebackene Version, ohne den Teil nach dem `+`.
image_version() {
  lauf "$ZEIT_KURZ" docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" || return 1
  WERT=$(sed -n 's/^COCKPIT_VERSION=//p' "$AUS")
  passt "$VERSION(\\+[0-9A-Za-z.-]+)?" "$WERT" && printf '%s\n' "${WERT%%+*}"
}

# groesser <a> <b>. Bei gleicher Nummer ist nur das Release größer als seine Vorabversion; zwei Vorabversionen gelten als gleich.
groesser() {
  printf '%s %s\n' "$1" "$2" | awk '
    function vergleich(x, y) { x = x ""; y = y ""; if (length(x) != length(y)) return length(x) > length(y) ? 1 : -1; return x > y ? 1 : (x < y ? -1 : 0) }
    { va = index($1, "-"); vb = index($2, "-")
      split(va ? substr($1, 1, va - 1) : $1, a, "."); split(vb ? substr($2, 1, vb - 1) : $2, b, ".")
      for (i = 1; i <= 3; i++) { v = vergleich(a[i], b[i]); if (v != 0) exit (v > 0 ? 0 : 1) }
      exit (!va && vb ? 0 : 1) }'
}

# Setzt IMAGE_ID. Der Container muss aus dieser Compose-Datei und dem Digest der `.env` stammen, sonst träfe das Update etwas anderes.
container_pruefen() {
  CONTAINER=
  if compose "$ZEIT_KURZ" ps -q "$DIENST"; then CONTAINER=$(head -c 200 "$AUS"); fi
  passt '[0-9a-f]{64}' "$CONTAINER" || { melden 'Das Cockpit läuft nicht.'; return 1; }
  lauf "$ZEIT_KURZ" docker inspect --format '{{.Image}} {{.Config.Image}} {{index .Config.Labels "com.docker.compose.project.config_files"}}' "$CONTAINER" ||
    { melden 'Das laufende Cockpit ließ sich nicht prüfen.'; return 1; }
  read -r IMAGE_ID IMAGE_NAME DATEIEN <"$AUS"
  [ "$IMAGE_NAME" = "$REPO@$STAND" ] || { melden 'Das laufende Cockpit stammt nicht aus dem Digest der .env: erst docker compose up -d --no-deps für das Cockpit.'; return 1; }
  [ "$DATEIEN" = "$COMPOSE_ORDNER/$COMPOSE_DATEI" ] || { melden "Das laufende Cockpit wurde mit anderen Compose-Dateien gestartet: $DATEIEN"; return 1; }
}

# --- Grenzen ---------------------------------------------------------------------------------------------------------------------------

heute_ausgefuehrt() {
  ANZAHL=0
  if [ -f "$ZUSTAND/tag" ]; then
    read -r TAG WERT <"$ZUSTAND/tag"
    if [ "$TAG" = "$(date +%F)" ] && passt '[0-9]{1,6}' "$WERT"; then ANZAHL=$WERT; fi
  fi
  printf '%s\n' "$ANZAHL"
}

genug_speicher() {
  FREI=$(sed -n 's/^MemAvailable: *\([0-9]*\) kB$/\1/p' /proc/meminfo)
  passt '[0-9]+' "$FREI" && [ $((FREI / 1024)) -ge "$MIN_SPEICHER_MB" ] || { melden 'Zu wenig freier Arbeitsspeicher.'; return 1; }
}

genug_platz() {
  genug_speicher || return 1
  lauf "$ZEIT_KURZ" docker info --format '{{.DockerRootDir}}' || return 1
  for ORDNER in "$(head -c 500 "$AUS")" "$COMPOSE_ORDNER" "$ZUSTAND"; do
    FREI=$(df -Pk -- "$ORDNER" 2>/dev/null | awk 'NR == 2 { print $4 }')
    passt '[0-9]+' "$FREI" && [ $((FREI / 1024)) -ge "$MIN_PLATZ_MB" ] || { melden "Zu wenig freier Platz: $ORDNER"; return 1; }
  done
}

laufzeit() { sed 's/[. ].*//' /proc/uptime; }

# --- Ende eines Updates ----------------------------------------------------------------------------------------------------------------

starten() { compose "$ZEIT_CONTAINER" up -d --no-deps "$1"; }

installer_starten() { [ -z "$INSTALLER_DIENST" ] || starten "$INSTALLER_DIENST"; }

# Bis auf das laufende und das vorige. Ohne `--force`: Was ein anderer Container noch nutzt, behält Docker.
# `-a`, weil neuere Docker-Versionen Images ohne Tag sonst nicht zeigen, und alle hier haben nur einen Digest.
images_aufraeumen() {
  lauf "$ZEIT_KURZ" docker image ls -a --digests --format '{{.Digest}}' "$REPO" || return 0
  sort -u "$AUS" >"$ZUSTAND/images"
  while read -r EINES; do
    if passt "$DIGEST" "$EINES" && [ "$EINES" != "$ALT" ] && [ "$EINES" != "$NEU" ]; then
      lauf "$ZEIT_KURZ" docker image rm "$REPO@$EINES" || true
    fi
  done <"$ZUSTAND/images"
}

abschliessen() {
  if ! installer_starten; then
    melden 'Das Update ist erledigt, aber der Installer startet nicht. Der nächste Lauf versucht es wieder.'
    fehler_zeigen
    return 1
  fi
  images_aufraeumen
  schritt_loeschen
  melden "Antrag $ANTRAG: Das Cockpit läuft mit Version $ZIEL."
}

# `up` heißt nur, dass der Container läuft. Ob das Cockpit darin antwortet, sagt erst /gesund.
cockpit_antwortet() {
  ENDE=$(($(laufzeit) + ZEIT_GESUND))
  until im_container 20 wget -q -O /dev/null http://127.0.0.1:3000/gesund; do
    [ "$(laufzeit)" -lt "$ENDE" ] || return 1
    sleep 3
  done
}

# rueckbau <warum>: zurück auf den alten Stand. Die Datenbank bleibt, wie sie ist; das alte Image läuft auch auf dem neueren Schema.
rueckbau() {
  if unveraendert; then
    schritt_loeschen
    melden "Antrag $ANTRAG $1. Der laufende Stand ist unverändert."
    return 0
  fi
  case $STAND in
    "$ALT") ;;
    "$NEU") env_setzen "$ALT" || { melden "$UMGEBUNG ließ sich nicht schreiben. Der nächste Lauf versucht es wieder."; return 1; } ;;
    *)
      schritt_loeschen
      melden "Antrag $ANTRAG $1. In der .env steht inzwischen ein anderer Digest, das Skript ändert daran nichts. Bitte prüfen, ob Cockpit und Installer laufen."
      return 0
      ;;
  esac
  STAND=$ALT
  if ! { starten "$DIENST" && installer_starten; }; then
    melden 'Der alte Stand ließ sich nicht starten. Der nächste Lauf versucht es wieder.'
    fehler_zeigen
    return 1
  fi
  schritt_loeschen
  melden "Antrag $ANTRAG $1. Der alte Stand ist wieder eingetragen und gestartet."
  [ -z "$INSTALLER_DIENST" ] || melden 'Hat die Migration die Datenbank schon geändert, ruht der Installer bis zum nächsten gelungenen Update.'
  cockpit_antwortet && return 0
  melden "Das alte Cockpit läuft wieder, antwortet aber seit $ZEIT_GESUND Sekunden nicht. Bitte nachsehen: docker compose logs $DIENST"
  return 1
}

# Erst melden, dann zurückbauen: Nur was `fehlgeschlagen` ist, wird zurückgenommen. Hat sich das neue Cockpit im letzten Moment doch
# gemeldet, gilt `erledigt`, und es bleibt.
zuruecknehmen() {
  kern_update fehlgeschlagen "$ANTRAG" "$GRUND"
  case $? in
    0) rueckbau "ist gescheitert ($GRUND)" ;;
    3) nach_status "$(status_lesen)" ;;
    4) nach_status fehlt ;;
    *)
      melden "Antrag $ANTRAG: Der Fehlschlag ließ sich nicht melden. Es bleibt alles, wie es ist; der nächste Lauf versucht es wieder."
      fehler_zeigen
      return 1
      ;;
  esac
}

nach_status() {
  case $1 in
    erledigt)
      if [ "$STAND" != "$NEU" ]; then
        # Nicht durch dieses Update: Das neue Image war nie in der `.env`, oder jemand hat sie geändert.
        rueckbau 'steht auf „erledigt“, obwohl der neue Digest nicht in der .env steht'
      elif starten "$DIENST"; then
        # Nach einem Abbruch kann der Container seitdem fehlen; läuft er, ändert `up` nichts.
        abschliessen
      else
        melden "Antrag $ANTRAG ist erledigt, aber das neue Cockpit ließ sich nicht starten. Der nächste Lauf versucht es wieder."
        fehler_zeigen
        return 1
      fi
      ;;
    fehlgeschlagen) rueckbau "ist gescheitert ($GRUND)" ;;
    zurueckgezogen) rueckbau 'wurde inzwischen zurückgezogen' ;;
    # Aus `freigegeben` führt kein Weg dorthin: Die Datenbank kommt aus einer Sicherung, oder die Nummer war erfunden.
    beantragt) rueckbau 'steht wieder auf „beantragt“' ;;
    fehlt) rueckbau 'gibt es in der Datenbank nicht' ;;
    *)
      melden "Antrag $ANTRAG: Der Status ist nicht lesbar oder unerwartet. Es bleibt alles, wie es ist; der nächste Lauf versucht es wieder."
      return 1
      ;;
  esac
}

# --- Der Ablauf ------------------------------------------------------------------------------------------------------------------------

# Nach einem Abbruch entscheidet der Status in der Datenbank.
fortsetzen() {
  if ! schritt_lesen; then
    melden "$SCHRITT ist beschädigt. Bitte Digest in der .env und Status des Antrags prüfen, dann die Datei löschen."
    return 1
  fi
  STATUS=$(status_lesen)
  melden "Antrag $ANTRAG wurde unterbrochen, Status: $STATUS."
  case $STATUS in
    freigegeben)
      if unveraendert; then
        schritt_loeschen
        beginnen
      else
        rueckbau 'steht wieder auf „freigegeben“'
      fi
      ;;
    laeuft) zuruecknehmen ;;
    *) nach_status "$STATUS" ;;
  esac
}

beginnen() {
  # Auch ohne Antrag: Keine Ausgabe heißt, dass die Einrichtung stimmt.
  container_pruefen || return 1
  im_cockpit "$ZEIT_KURZ" naechster
  case $? in
    0) ;;
    2)
      melden 'Das laufende Cockpit kennt kern-update nicht. Das erste Update geht von Hand: docs/installation.md, Abschnitt 8.'
      return 1
      ;;
    *)
      melden 'Das Cockpit antwortet nicht.'
      return 1
      ;;
  esac
  [ -s "$AUS" ] || return 0

  # Genau die eine Zeile, Byte für Byte: Alles andere stammt nicht von `kern-update`.
  read -r ANTRAG ZIEL NEU REST <"$AUS"
  if ! { [ -z "$REST" ] && ist_nummer "$ANTRAG" && [ "${#ZIEL}" -le 64 ] && passt "$VERSION" "$ZIEL" && passt "$DIGEST" "$NEU" &&
    printf '%s %s %s\n' "$ANTRAG" "$ZIEL" "$NEU" | cmp -s - "$AUS"; }; then
    melden 'Die Antwort des Cockpits hat nicht die erwartete Form. Es passiert nichts.'
    return 1
  fi
  ALT=$STAND
  LAUFEND=$(image_version "$IMAGE_ID") || { melden 'Die laufende Version ist nicht feststellbar. Es passiert nichts.'; return 1; }

  if groesser "$ZIEL" "$LAUFEND"; then
    ERSTER=platz
    ANZAHL=$(heute_ausgefuehrt)
    if [ "$ANZAHL" -ge "$ANTRAEGE_JE_TAG" ]; then
      melden "Antrag $ANTRAG wartet bis morgen: Heute liefen schon $ANZAHL Updates."
      return 0
    fi
  else
    ERSTER=version
  fi

  # Schon `start` braucht einen eigenen Container. Der Antrag bleibt freigegeben, bis wieder Speicher frei ist.
  genug_speicher || { melden "Antrag $ANTRAG wartet, der nächste Lauf versucht es wieder."; return 0; }

  schritt_schreiben "$ERSTER" || { melden "$SCHRITT ließ sich nicht schreiben. Es passiert nichts."; return 1; }
  # Nie über das laufende Cockpit: Sonst löste eine erfundene Antwort Sicherung und Update aus.
  im_image "$ALT" "$ZEIT_CONTAINER" kern-update start "$ANTRAG"
  case $? in
    0) ;;
    3)
      # Meist zurückgezogen. Es kann aber auch ein Start sein, der nach seiner Zeitgrenze doch noch ankam: Dann bliebe er ohne
      # Schrittdatei für immer auf `laeuft`. Ohne klare Antwort bleibt sie liegen, und der nächste Lauf sieht nach.
      STATUS=$(status_lesen)
      case $STATUS in
        laeuft)
          melden "Antrag $ANTRAG läuft schon, begonnen von einem früheren Lauf. Er wird als gescheitert abgeschlossen."
          zuruecknehmen
          ;;
        freigegeben) nach_status unbekannt ;;
        *) nach_status "$STATUS" ;;
      esac
      return
      ;;
    4)
      nach_status fehlt
      return 1
      ;;
    *)
      melden "Antrag $ANTRAG: Der Start ließ sich nicht melden. Der nächste Lauf sieht nach."
      return 1
      ;;
  esac
  if [ "$ERSTER" = version ]; then
    melden "Antrag $ANTRAG: $ZIEL ist nicht neuer als die laufende Version $LAUFEND. Zurück geht es nur von Hand."
    zuruecknehmen
    return
  fi
  melden "Antrag $ANTRAG: Update von $LAUFEND auf $ZIEL beginnt."
  if printf '%s %s\n' "$(date +%F)" "$((ANZAHL + 1))" >"$ZUSTAND/tag" && vorbereiten && umstellen; then
    abschliessen
  else
    zuruecknehmen
  fi
}

# Nicht über `lauf`: Dessen Grenze gälte auch für die Dateien der Sicherung. Ihre Ausgabe geht durch `tail`, nur das Ende bleibt. Auch
# `tail` hat eine Zeitgrenze, falls die Sicherung einen Prozess hinterlässt, der die Ausgabe offen hält.
sichern() {
  CODE=$({
    {
      timeout -k 10 "$ZEIT_SICHERUNG" "$SICHERUNG_BEFEHL" </dev/null 2>&1 3>&- 9>&-
      echo $? >&3
    } | timeout -k 10 $((ZEIT_SICHERUNG + 30)) tail -c 20000 >"$FEHLER"
  } 3>&1)
  return "${CODE:-1}"
}

# Alles, was den laufenden Stand nicht berührt.
vorbereiten() {
  genug_platz || return 1

  schritt_schreiben sicherung || return 1
  sichern
  CODE=$?
  [ ! -s "$FEHLER" ] || { melden 'Ausgabe der Sicherung:'; fehler_zeigen; }
  if [ "$CODE" -ne 0 ]; then
    melden 'Die Sicherung ist gescheitert.'
    return 1
  fi

  schritt_schreiben laden || return 1
  if ! lauf "$ZEIT_LADEN" docker pull "$REPO@$NEU"; then
    melden 'Das neue Image ließ sich nicht laden.'
    fehler_zeigen
    return 1
  fi
  GELADEN=$(image_version "$REPO@$NEU") || GELADEN=unbekannt
  if [ "$GELADEN" != "$ZIEL" ]; then
    schritt_schreiben version
    melden "Im Image steckt Version $GELADEN, beantragt ist $ZIEL."
    return 1
  fi
}

umstellen() {
  # Vor dem ersten Eingriff: Ab hier gehört zum Rückweg auch der alte Digest.
  if ! schritt_schreiben migration; then
    GRUND=laden
    return 1
  fi
  if [ -n "$INSTALLER_DIENST" ] && ! compose "$ZEIT_CONTAINER" stop "$INSTALLER_DIENST"; then
    melden 'Der Installer ließ sich nicht anhalten.'
    fehler_zeigen
    return 1
  fi
  env_setzen "$NEU" || { melden "$UMGEBUNG ließ sich nicht schreiben."; return 1; }
  STAND=$NEU
  compose_folgt "$NEU" || { melden 'Die Compose-Datei nimmt den neuen Digest nicht an.'; return 1; }
  if ! im_image "$NEU" "$ZEIT_MIGRATION" migrieren; then
    melden 'Die Migration ist gescheitert.'
    fehler_zeigen
    return 1
  fi

  schritt_schreiben start || return 1
  if ! starten "$DIENST"; then
    melden 'Das neue Cockpit ließ sich nicht starten.'
    fehler_zeigen
    return 1
  fi
  # `erledigt` setzt nur das neue Cockpit selbst, kurz nachdem es Anfragen annimmt.
  ENDE=$(($(laufzeit) + ZEIT_ERLEDIGT))
  while [ "$(laufzeit)" -lt "$ENDE" ]; do
    if im_cockpit 20 status "$ANTRAG"; then
      case $(status_wort) in
        erledigt) return 0 ;;
        fehlgeschlagen) break ;;
      esac
    fi
    sleep 3
  done
  # Mit dem Rückweg verschwindet der Container und sein Log. Darin kann das Erststart-Token stehen: nur für root, nie ins Protokoll des Servers.
  melden 'Das neue Cockpit hat sich nicht als erledigt gemeldet.'
  if compose "$ZEIT_KURZ" logs --no-color --tail 200 "$DIENST" && cp "$AUS" "$ZUSTAND/letzter-fehlstart.log"; then
    melden "Sein Log: $ZUSTAND/letzter-fehlstart.log"
  else
    melden 'Sein Log ließ sich nicht sichern.'
  fi
  return 1
}

haupt() {
  [ "$(id -u)" -eq 0 ] || { melden 'Das Skript braucht root.'; exit 1; }
  mkdir -p "$ZUSTAND" && chmod 700 "$ZUSTAND" || exit 1
  exec 9>"$ZUSTAND/sperre" || exit 1
  # Läuft schon einer, auch ein Rest nach einem Abbruch: Er hält die Sperre, bis sein letzter Docker-Aufruf endet.
  flock -n 9 || exit 0
  konfiguration_lesen || exit 1
  rm -f -- "$UMGEBUNG".cockpit-aktualisieren.??????
  einrichtung_pruefen || exit 1
  if [ -e "$SCHRITT" ]; then fortsetzen; else beginnen; fi
}

# In einer Zeile: Die Shell liest das Skript stückweise, und es kann während eines Laufs ersetzt werden.
haupt; exit
