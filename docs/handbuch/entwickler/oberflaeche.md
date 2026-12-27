# Oberfläche und Stylesheet

[Zurück zum Handbuch](../README.md)

Serverseitig gerenderte Seiten (Eta) mit **Tailwind CSS v4**. Gestaltet ist nach einem Prototyp
(nicht im Repo): Karten auf `page`-Grund, schmale Beschriftungen,
IBM Plex, Hell und Dunkel. Der Prototyp zeigt Übersicht, Chat, Buchungen, Meldungen und Einstellungen;
Anmelde- und Einrichtungsseiten sind aus derselben Sprache abgeleitet.

## Stylesheet bauen

```bash
npm run assets          # einmal bauen
npm run assets:watch    # neu bauen, sobald sich views/ oder assets/css/ ändern
```

`src/assets/bauen.ts` lässt die Tailwind CLI `assets/css/input.css` bauen (nur `views/` wird nach Klassen
durchsucht, `source(none)` plus `@source`), kopiert die Schriften aus `node_modules` und gibt **jeder Datei den
Hash ihres Inhalts im Namen**. Das Ergebnis liegt in `assets/gebaut/` (gitignoriert):

| Datei | Zweck |
| --- | --- |
| `cockpit.<hash>.css` | das Stylesheet, mit umgeschriebenen Schrift-Adressen (`/assets/<name>`) |
| `ibm-plex-sans-latin-wght-normal.<hash>.woff2` | IBM Plex Sans, variabel (400–700), Subset „latin" |
| `ibm-plex-mono-latin-500-normal.<hash>.woff2` | IBM Plex Mono 500, Subset „latin" |
| `manifest.json` | Name des Stylesheets und Inhaltstyp jeder Datei |

Im Image läuft der Schritt im Build-Stage (`RUN npm run assets`); die Laufzeit enthält nur das Ergebnis, kein
Tailwind und keine Schriftpakete (die Pakete sind `devDependencies`, das Image installiert mit `--omit=dev`).
Renovate hält Tailwind und die Schriften aktuell. Ohne gebaute Assets **startet die Anwendung nicht** und
sagt, dass `npm run assets` fehlt; in Tests baut `test/global-setup-assets.ts` sie einmal je Lauf.

**Auslieferung:** `GET /assets/<name>` (`src/server/routes/assets.ts`) mit
`cache-control: public, max-age=31536000, immutable` und `x-content-type-options: nosniff`. Der Name ist ein
Schlüssel im Manifest, kein Dateipfad: unbekannte Namen, das Manifest selbst und Pfadtricks ergeben 404. Die Route
steht **in jedem Zustand** offen (Tor-Kategorie „immer", Tabelle unter [Routen](routen.md)), weil schon die
Anmeldeseite und die Einrichtung ohne zweiten Faktor ihr Stylesheet brauchen. Außerhalb von Produktion liest die
Anwendung das Manifest bei jeder Anfrage neu (Watch-Betrieb ohne Neustart), in Produktion einmal beim Start.

**Keine Fremdanfragen:** kein CDN, keine Google Fonts, kein Skript und kein Stil von außen. Der Build bricht ab,
wenn das Stylesheet auf etwas anderes als eine lokale `.woff2`-Datei zeigt; `test/layout.test.ts` und
`test/assets.test.ts` prüfen Views, gerenderte Seiten und Stylesheet auf fremde Hosts.

**Lizenz der Schriften:** IBM Plex steht unter der SIL Open Font License 1.1 (die Lizenztexte liegen in den
Paketen `@fontsource-variable/ibm-plex-sans` und `@fontsource/ibm-plex-mono`). Es ist kein Tailwind-Plus-Material
im Repo; wer Bausteine daraus übernehmen will, klärt vorher die Lizenz.

## Layout und Bausteine

`views/layout.eta` ist das einzige Dokument: `lang="de"`, Viewport, `color-scheme`, Titel (`<Titel> · Cockpit`),
Stylesheet und `<main>`, in zwei Formen: **angemeldete Seiten** (sie übergeben `nav`) bekommen den App-Rahmen des
Prototyps (siehe „App-Rahmen und Navigation"), **Seiten ohne Konto** (Anmelden, Erststart, Einlösen) die Wortmarke
und eine schmale Karte. Jede Seite beginnt mit `<% layout('layout') %>` bzw. `<% layout('layout', { nav: it.nav }) %>`
und schreibt nur ihren Inhalt; `app.render` setzt Stylesheet und Instanznamen, eine Seite kann beides weder
vergessen noch überschreiben.

| Baustein | Datei | Angaben |
| --- | --- | --- |
| Kopf (ohne Konto) | `views/partials/kopf.eta` | — (Wortmarke) |
| App-Rahmen | `views/partials/rahmen.eta` | `nav`, `instanz` (setzt das Layout) |
| Seitenkopf | `views/partials/seiten-kopf.eta` | `titel`, `instanz`, `pfad`; optional `ansicht` („Ansicht: Betreuer") |
| Hell und Dunkel | `views/partials/darstellung.eta` | `pfad`, `art` (`breit` oder `rund`) |
| Symbol | `views/partials/symbol.eta` | `name` (Strichzeichnung aus dem Prototyp) |
| Hinweisbox | `views/partials/hinweis.eta` | `art` (`fehler`, `info`, `ok`), `text` |
| Formularfeld | `views/partials/feld.eta` | `id`, `label`; optional `name`, `typ`, `wert`, `autocomplete`, `minlength`, `maxlength`, `inputmode`, `autocapitalize`, `spellcheck`, `nurLesen`, `mono`, `pflicht`, `hilfe` |
| Schaltfläche | `views/partials/knopf.eta` | `text`; optional `art` (`primaer`, `sekundaer`) |

**Neue Seite anlegen:** `views/<name>.eta` mit `<% layout('layout') %>` (angemeldet: mit `nav` und dem Seitenkopf,
der die `<h1>` trägt), genau einer `<h1>`, Feldern über `feld.eta`;
danach in `test/layout.test.ts` Beispieldaten eintragen (sonst schlägt der Test an). Regeln, die die Tests
durchsetzen: keine Seite am Layout vorbei, **kein `style=`, kein `<style>`, kein Inline-Skript, kein
`on…=`-Attribut** (das verlangt die Content-Security-Policy, siehe [unten](#sicherheits-header-und-csp)),
jedes Formularfeld hat ein `<label for>`. Der QR-Code ist ein Inline-SVG ohne `style`; seine Größe setzt `.qr svg`.
Interaktive Teile sind eigene Browser-Skripte ohne Build in `assets/js/`, kein Alpine, kein React.

## App-Rahmen und Navigation

Die angemeldeten Seiten laufen in einem Rahmen nach dem Tailwind-Plus-Muster „Sidebar layout with off-canvas mobile menu":
**ab 1024 px** eine feste Seitenleiste (Wortmarke, Instanzname, Navigation, unten Version, Hell-Dunkel-Schalter und Abmelden),
**darunter** dieselbe Navigation als **Schublade** von links, die der Menüknopf der Kopfzeile öffnet. Eine Tab-Leiste gibt
es nicht mehr. Ein Markup für beide Größen (`views/partials/rahmen.eta`, `navigation.eta`), genau eine
`<nav aria-label="Hauptnavigation">`. Die Kopfzeile (`views/partials/kopfzeile.eta`) trägt mobil Menüknopf, Titel und die
Glocke, am Desktop nur die Glocke.

Die Navigation liefert `navigationFuerZugang('<seite>', zugang, request.url)` (`src/server/navigation.ts`, eine reine
Funktion). `<seite>` ist `dashboard`, `modul`, `betrieb`, `verwaltung`, `konto`, `benachrichtigungen`, `chat` oder
`meldungen`; markiert wird der Eintrag mit dem längsten Pfad-Präfix von `request.url`. Aufruf aus einer Hilfsfunktion
ohne `request` (etwa eine Bestätigungsseite nach einem POST): den üblichen Pfad der Seite als dritte Angabe nennen, nie
die Adresse einer POST-Route (dorthin kehrt der Hell-Dunkel-Schalter zurück).

| Eintrag | Ziel |
| --- | --- |
| Dashboard | `/` |
| Gruppen | die Menüeinträge der Registry (`zugang.navigation`, `navigation-lesen.ts`): Kerngruppe „Betrieb" (Agenten, Zeitplan, Freigaben), je Modul seine Gruppe |
| Verwaltung | `/verwaltung`, nur mit einem der Rechte `erscheinungsbild_aendern`, `update_beantragen`, `benutzer_sehen`, `betreuer_zugriff_freigeben`, `betriebs_admins_betreuen`, `rollen_verwalten`, `module_installieren`, `technik_sehen`, `einladen` |
| Mein Konto | `/konto` |

- **Gruppen** sind `<details data-merken="nav-<kennung>">`; der Standard der Instanz steht im Attribut `open`, den Stand je
  Nutzer merkt `assets/js/pwa.js` im Browser. Eine Gruppe mit der aktuellen Seite ist immer offen.
- **Zahlen** stehen an Modulen mit `badge` (ungelesene Zeilen ihres Postfachs) und an „Freigaben" (offene Entwürfe), mit
  Klartext für Screenreader.
- **Chat und Meldungen** sind keine Einträge mehr; man erreicht sie aus der Glocke. `/mehr` leitet mit 303 zu `/verwaltung` (ohne Verwaltungsrecht zu `/`), `/einstellungen` mit 303 zu `/konto`. Die Verwaltung (`/verwaltung`, `src/server/routes/verwaltung.ts`) hat die Bereiche System und Betrieb und Daten; die Abschnitte der früheren Einstellungen liegen als Partials unter `views/partials/einstellungen/`.
- **Schublade:** Menüknopf (`data-schublade-oeffnen`, `aria-controls="schublade"`, `aria-expanded`), Hintergrund und
  Schließen-Knopf (`data-schublade-schliessen`), Esc schließt, der Fokus kehrt zum Menüknopf zurück
  (`schubladeVerdrahten` in `pwa.js`, Test `test/pwa-skript.test.ts`). Ohne Skript bleibt sie zu.
- **Ein Link ist keine Zugriffsregel.** Die Route prüft selbst (Tor, Rechte). Die Navigation zeigt nur, was diese Prüfung
  ohnehin durchlässt, und nutzt dafür dieselbe Regel (`hatRecht`, bei Modulen `modulZugriffErlaubt`).
- **Abmelden ist ein Formular** (`POST /abmelden`, die vorhandene Route), kein Link: ein GET dürfte nichts ändern. Unten in
  der Seitenleiste bzw. Schublade. Ohne Sitzung gibt es keins.
- **Neue Seite in die Navigation:** über das Manifest des Moduls (`menue:` mit Gruppe, siehe `docs/modul-manifest.md`), für
  den Kern in `KERN_MANIFEST` (`src/module/manifest/kern.ts`); ein neues Symbol in `views/partials/symbol.eta`.
- **Rückweg auf Unterseiten:** Jede Seite unterhalb der Hauptseiten übergibt dem Seitenkopf
  `zurueck: { href, ziel }`. Mobil erscheint dann links neben dem Titel der runde Zurück-Knopf des Prototyps (in der
  installierten App gibt es keine Browserleiste); am Desktop führen Seitenleiste, Brotkrume und Listenspalte zurück. Die
  Karten der Übersicht hängen `?von=uebersicht` an, dann führt der Knopf zur Übersicht statt zur Liste
  (`src/module/rueckweg.ts`, nur dieser eine Wert zählt). Geprüft in `test/rueckweg.test.ts` und den Modultests.
- **Seiten aktualisieren sich selbst:** Übersicht, Meldungen und alle Modulseiten übergeben dem Seitenkopf
  `aktualisieren: 60` (→ `data-aktualisieren`) und zeigen „Stand: …". `assets/js/pwa.js` lädt sie neu, sobald der
  Stand älter als 60 s ist — geprüft alle 15 s und sofort beim Zurückkehren in die App. Nie, solange die Seite verborgen
  ist, das Gerät offline ist oder ein Formular bearbeitet wird (Fokus in einem Feld oder ein Feld geändert). Gecacht
  wird nichts (`no-store`, der Service Worker hat keinen `fetch`-Handler). Seiten mit Eingaben oder Einstellungen
  bekommen `aktualisieren` nie. Tests: `test/pwa-skript.test.ts`, `test/aktualisieren.test.ts`, die Modultests.

## Hell und Dunkel

Der Hell-Dunkel-Schalter ist ein Formular (`POST /darstellung`, `hell` oder `dunkel`), **kein Skript**. Das Cockpit
merkt sich die Wahl ein Jahr lang im Browser (Cookie `__Host-darstellung`, `HttpOnly`, `SameSite=Lax` — die Wahl hängt
am Browser, nicht am Konto) und setzt sie beim Ausliefern jeder HTML-Seite als `data-theme` auf `<html>` (ein
`onSend`-Haken vor dem ETag, mit `Vary: Cookie`). Ohne Wahl folgt die Seite dem Gerät. Der Rücksprung geht nur auf
eine eigene Seite, sonst zur Übersicht. Beide Knöpfe („Dunkle Ansicht", „Helle Ansicht") stehen im Markup; welcher sichtbar
ist, entscheidet das CSS über die Variante `dunkel:`. In der Ansicht als Rolle fehlt der Schalter ganz.

## Fehlerseiten und Rückfragen

**Fehlerseiten** (`src/server/fehlerseite.ts`): Wer `text/html` annimmt, bekommt außerhalb von `/intern` und `/api` eine Seite, alle
anderen (Agenten, `fetch`) dieselbe JSON-Antwort wie bisher. `htmlErwartet` entscheidet das, `fehlerseiteSenden` sendet Seite oder
JSON (403, 404, 500), `formularAbweisen` die Herkunfts-Abweisung der Formulare. `registriereFehlerseiten` setzt den Handler für
Fehler und unbekannte Adressen, `adressFehlerSenden` den für unbrauchbare Adressen (`frameworkErrors`). Die 404 ist immer die
neutrale (`nichtGefunden`): Sie sagt nicht, ob die Seite fehlt oder das Recht. Die übrigen Seiten rendert `views/fehler.eta`, ohne
Navigation und ohne den Grund; der steht nur im Log.

**Rückfragen** (`src/server/routes/rueckfrage.ts`, `rueckfrageSenden`): Vor Entfernen, Löschen und Sperren fragt `GET` auf derselben
Adresse, auf der `POST` handelt (eigenes und Rollen-Dashboard, eigene Rolle, Kanal, Betreuer-Person). Die Seite ändert nichts. Die
Route prüft vorher dasselbe Recht wie der `POST`. Der Kasten ist `views/partials/rueckfrage-kasten.eta`; ihn nutzt auch die
Rückfrage bei Anmeldung und Sicherheit.

## Theme-Werte an einer Stelle

Alle Farben und Schriften stehen oben in `assets/css/input.css`, im Block `@theme static`: **je Farbe ein Wert**,
`light-dark(hell, dunkel)` oder einer für beide. Welcher gilt,
entscheidet `color-scheme`: ohne Wahl das Gerät, sonst der Hell-Dunkel-Schalter. Die Namen erscheinen als Klassen
(`bg-page`, `text-ink-2`, `border-line`). `light-dark()` verlangt Safari 17.5, Chrome 123 oder Firefox 120.

Abweichungen vom Prototyp sind reine **Kontrast-Korrekturen** (WCAG AA), im Kopf der Datei begründet:
`ink-3` hell `#9aa1af → #667085` und dunkel `#767c8a → #8a90a0`, `ok` hell `#1c8a4b → #187a41`,
`warn` hell `#a8620a → #9a5808`. Eingabefelder tragen den dunkleren Rand `field-line` (mindestens 3 : 1 gegen die
Fläche); die helle Kartenlinie des Prototyps bliebe für ein Formularfeld zu blass. Der Primärknopf ist in beiden Modi Orange `#ff6d20` mit Navy-Schrift `#000b20` (Weiß auf Orange erreicht
nur 2,8 : 1); die Seitenleiste ist in beiden Modi Navy (`--color-side*`). Eingaben haben auf dem Telefon 16 px, damit iOS nicht in das Feld
hineinzoomt.

## Barrierefreiheit (Grundprüfung)

- **Beschriftung:** jedes Formularfeld hat ein `<label for>` mit passender `id` (Test über alle gerenderten Seiten).
- **Fokus:** jedes bedienbare Element zeigt einen 2-px-Rahmen in `focus` (hell `#ed651e`, dunkel `#ff8a4c`); ein
  Sprunglink „Zum Inhalt springen" führt an den Kopf vorbei.
- **Kontrast:** `test/kontrast.test.ts` liest die Farben aus `input.css` und misst jedes verwendete Paar in beiden
  Modi: Text mindestens 4,5 : 1, Feldrand und Fokus mindestens 3 : 1.
- **Meldungen:** Fehler sind `role="alert"`, Erfolg `role="status"`; das Symbol ist `aria-hidden`.

## Sicherheits-Header und CSP

Das Cockpit setzt die Sicherheits-Header **selbst** (`src/server/sicherheit.ts`, ein `onSend`-Haken), nicht der
Proxy: so gelten sie hinter Caddy und hinter Traefik gleich. Sie stehen auf jeder Antwort, auch auf Fehlern, 404,
Weiterleitungen und den Antworten des Tors; der Chat-Strom (`reply.hijack()`) schreibt sie selbst.

| Header | Wert | Warum |
| --- | --- | --- |
| `Strict-Transport-Security` | `max-age=31536000` | ohne `includeSubDomains`/`preload`: die Domain ist ein Parameter, daneben laufen andere Dienste |
| `Content-Security-Policy` | jede Quelle `'self'`; `object-src`, `base-uri`, `frame-ancestors` `'none'`; `form-action 'self'` | kein Inline, kein `eval`, keine fremden Quellen |
| `X-Frame-Options` | `DENY` | für Browser ohne `frame-ancestors` |
| `X-Content-Type-Options` | `nosniff` | |
| `Referrer-Policy` | `same-origin` | |
| `Permissions-Policy` | Kamera, Mikrofon, Ortung, Zahlung, USB aus | Passkeys stehen nicht darin: ihr Standard ist schon „eigener Ursprung“ |

**Für neue Views gilt deshalb:** kein `<script>` ohne `src`, kein `style=`/`<style>`, keine `on…=`-Attribute, keine
`javascript:`-Links, keine fremden Quellen. Der Browser würde all das stumm blockieren; `test/views-csp.test.ts` fällt
schon vorher auf. Verhalten gehört in eine Skriptdatei, Aussehen in `input.css`.
