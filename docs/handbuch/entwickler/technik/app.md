# App und Push: Umsetzung

[Zurück zum Handbuch](../../README.md)

Das Cockpit ist eine installierbare Web-App: Web Push geht auf iPhone und iPad erst ab iOS 16.4 und **nur**
nach „Zum Home-Bildschirm".

- **Manifest** `GET /manifest.webmanifest`: Name der Instanz, `display: standalone`, Start und Geltungsbereich `/`,
  Symbole in 192 und 512 px (auch `maskable`), dazu `apple-touch-icon` (180 px) und ein Favicon (32 px, auch unter
  `/favicon.ico`). Das Standard-Symbol — ein Rundinstrument in Weiß auf dem Akzent — zeichnet das Cockpit selbst
  (`src/pwa/icon.ts`), ohne Binärdatei im Repo.
- **Eigenes Symbol:** Betreuer und Betriebs-Admin (Recht `erscheinungsbild_aendern`) laden unter
  Verwaltung → Erscheinungsbild ein Logo hoch (PNG, JPEG oder WebP, längere Seite mindestens 512 px, höchstens 5 MB; nie
  SVG) oder setzen auf den Standard zurück. Der Browser schneidet zu (mit Rand: das ganze Logo in der sicheren Zone für
  `maskable`; ohne: Ausschnitt aus der Mitte), legt es auf eine Hintergrundfarbe und schickt ein PNG mit 512 × 512 px
  (`POST /einstellungen/app-symbol`, JSON, Herkunft Pflicht). Das Cockpit liest es streng (`src/pwa/png.ts`: nur 8 Bit
  RGB/RGBA, genau diese Größe, gedeckelt entpackt), rechnet die kleineren Größen selbst und speichert nur, was es neu
  kodiert hat (`cockpit.app_symbol`, Migration 0035; nie gelöscht, Zurücksetzen markiert). Protokoll
  `erscheinungsbild_geaendert`. Seiten und Manifest verweisen auf `/icons/<name>.<hash>.png` (ein Jahr
  zwischenspeicherbar); die Adressen ohne Hash liefern immer das aktuelle. Installierte Apps übernehmen ein neues
  Symbol erst nach dem Neu-Hinzufügen (iOS) bzw. irgendwann (Android) — Plattformverhalten.
- **Service Worker** `GET /sw.js`, Geltungsbereich `/`. **Er speichert nichts**, auch keine statischen Dateien: nach dem
  Abmelden liegt nichts vom Cockpit im Gerät. Push nimmt er an.
- **Vor dem Tor:** Manifest, Service Worker, Favicon und Symbole (`APP_DATEIEN` und `SYMBOL_PFAD`), weil der Browser
  das Manifest ohne Cookie holt — genau diese Pfade, exakt, kein Unterpfad. Sie tragen keine Daten außer dem Namen der
  Instanz. `GET /pwa.js` (Anmeldung des Service Workers) bleibt dahinter und lädt nur auf angemeldeten Seiten.
- **Benachrichtigungen** unter „Mein Konto“: ob sie auf diesem Gerät gehen — möglich, erlaubt, abgelehnt, nicht
  unterstützt, oder (iPhone/iPad im Safari-Tab) mit der Anleitung „Zum Home-Bildschirm". Die Erkennung ist eine reine
  Funktion (`pushZugang` in `assets/js/pwa.js`); ein iPad, das sich als Mac ausgibt, verrät sich über den Touchscreen.
- **Web Push:** das VAPID-Paar erzeugt `vapid-erzeugen` einmal; es steht in der Umgebung der Instanz, nie in
  der Datenbank. Unter „Mein Konto“ schaltet jedes Gerät Push an und aus (`POST /push/abo`, `/push/abmelden`, JSON,
  Herkunft Pflicht); die Liste der eigenen Geräte (Name aus dem Push-Dienst abgeleitet) entfernt eines auch ohne
  Skript. Push geht bei jeder Antwort des Koordinators und bei allem Dringenden an die Geräte des Kanalbesitzers — nur
  „Neue Antwort des Assistenten" bzw. „Dringende Nachricht im Chat", **nie der Text**; der Klick öffnet immer `/chat`.
  Abos, die der Dienst nicht mehr kennt (404/410), werden abgemeldet, nicht gelöscht; ins Log kommt nur der Dienst, nie
  der Endpoint. Verschlüsselung und Signatur übernimmt `web-push`.
  Wird ein Zugang zurückgesetzt oder entfernt, sind alle Abos des Kontos abgemeldet; an ein gesperrtes Konto geht kein Push. Das
  Ende einer Sitzung allein (Abmelden, Passwortwechsel, Entfernen eines Faktors) meldet kein Abo ab.
- **Push bei neuen Einträgen im Posteingang:** ein Takt im Prozess (eine Minute, nur mit VAPID, kein eigener
  Dienst) liest je Konto mit aktivem Abo den Posteingang wie der Badge — dieselben Abfragen, dieselben Rechte — und
  vergleicht mit dem zuletzt gemeldeten Stand (`cockpit.posteingang_push`, Migration `0041`: Gesamtzahl und gekürzte
  Kennzeichen der gesehenen Einträge, kein Inhalt). Neu ist, was noch nicht gesehen wurde, oder ein Zuwachs der Zahl.
  Höchstens ein Push je Konto und Minute, zusammengefasst; der erste Lauf und ein Neustart melden nichts; nach einem
  Sofort-Push (Antwort, dringend) wird der Stand festgehalten. Der Push nennt nie Absender oder Betreff, nur etwa
  „Freigabe nötig: eine Antwort wartet auf Sie." oder „2 neue Einträge im Posteingang.", und trägt die Zahl für das
  App-Symbol. Ziele stehen fest im Service Worker (`chat` → `/chat`, `posteingang` → `/#posteingang`, der den Posteingang
  aufklappt). Keine Ruhezeiten, Quellen nicht einzeln abschaltbar (bewusst so entschieden).
  `POST /push/test` (Formular unter „Mein Konto“) schickt einen Test-Push an alle eigenen Geräte, höchstens einen je
  Konto und 30 Sekunden.
