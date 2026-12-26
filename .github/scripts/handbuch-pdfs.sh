#!/bin/sh
# Prüft vor dem Hochladen, dass genau die vier PDFs des Handbuchs in der Version des Releases da sind (COPI-262).
#
#   sh .github/scripts/handbuch-pdfs.sh <version> <ordner>
set -eu

version=${1:?Version fehlt}
ordner=${2:?Ordner fehlt}

for teil in benutzer admin betreuer entwickler; do
  datei="$ordner/cockpit-handbuch-$teil-$version.pdf"
  if [ ! -f "$datei" ]; then
    echo "Es fehlt: $datei" >&2
    exit 1
  fi
  if [ "$(head -c 5 "$datei")" != '%PDF-' ]; then
    echo "Kein PDF: $datei" >&2
    exit 1
  fi
done

anzahl=$(find "$ordner" -type f | wc -l | tr -d ' ')
if [ "$anzahl" -ne 4 ]; then
  echo "Erwartet sind genau vier Dateien in $ordner, es sind $anzahl." >&2
  exit 1
fi
echo "Vier PDFs in Version $version"
