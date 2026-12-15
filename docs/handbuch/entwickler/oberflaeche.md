# Oberfläche und Stylesheet

[Zurück zum Handbuch](../README.md)

## Oberfläche und Stylesheet (Epic E1, COPI-30)

Serverseitig gerenderte Seiten (Eta) mit **Tailwind CSS v4**. Gestaltet ist nach Stefans Prototyp
aus Claude Design (`.cowork/prototyp`, gitignoriert): Karten auf `page`-Grund, schmale Beschriftungen,
IBM Plex, Hell und Dunkel. Der Prototyp zeigt Übersicht, Chat, Buchungen, Meldungen und Einstellungen;
Anmelde- und Einrichtungsseiten sind aus derselben Sprache abgeleitet.

### Stylesheet bauen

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
steht **in jedem Zustand** offen (Tor-Kategorie „immer", Tabelle unter „E2: was erreichbar ist"), weil schon die
Anmeldeseite und die Einrichtung ohne zweiten Faktor ihr Stylesheet brauchen. Außerhalb von Produktion liest die
Anwendung das Manifest bei jeder Anfrage neu (Watch-Betrieb ohne Neustart), in Produktion einmal beim Start.

**Keine Fremdanfragen:** kein CDN, keine Google Fonts, kein Skript und kein Stil von außen. Der Build bricht ab,
wenn das Stylesheet auf etwas anderes als eine lokale `.woff2`-Datei zeigt; `test/layout.test.ts` und
`test/assets.test.ts` prüfen Views, gerenderte Seiten und Stylesheet auf fremde Hosts.

**Lizenz der Schriften:** IBM Plex steht unter der SIL Open Font License 1.1 (die Lizenztexte liegen in den
Paketen `@fontsource-variable/ibm-plex-sans` und `@fontsource/ibm-plex-mono`). Es ist kein Tailwind-Plus-Material
im Repo; wer Bausteine daraus übernehmen will, klärt vorher die Lizenz (Stefan).

### Layout und Bausteine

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
| Dark Mode | `views/partials/darstellung.eta` | `pfad`, `art` (`breit` oder `rund`) |
| Symbol | `views/partials/symbol.eta` | `name` (Strichzeichnung aus dem Prototyp) |
| Hinweisbox | `views/partials/hinweis.eta` | `art` (`fehler`, `info`, `ok`), `text` |
| Formularfeld | `views/partials/feld.eta` | `id`, `label`; optional `name`, `typ`, `wert`, `autocomplete`, `minlength`, `maxlength`, `inputmode`, `autocapitalize`, `spellcheck`, `nurLesen`, `mono`, `pflicht`, `hilfe` |
| Schaltfläche | `views/partials/knopf.eta` | `text`; optional `art` (`primaer`, `sekundaer`) |

**Neue Seite anlegen:** `views/<name>.eta` mit `<% layout('layout') %>` (angemeldet: mit `nav` und dem Seitenkopf,
der die `<h1>` trägt), genau einer `<h1>`, Feldern über `feld.eta`;
danach in `test/layout.test.ts` Beispieldaten eintragen (sonst schlägt der Test an). Regeln, die die Tests
durchsetzen: keine Seite am Layout vorbei, **kein `style=`, kein `<style>`, kein Inline-Skript, kein
`on…=`-Attribut** (eine strenge Content-Security-Policy bleibt so möglich; sie selbst ist nicht Teil von COPI-30),
jedes Formularfeld hat ein `<label for>`. Der QR-Code ist ein Inline-SVG ohne `style`; seine Größe setzt `.qr svg`.
Interaktive Teile kommen später mit Stimulus, nicht mit Alpine oder React.

### App-Rahmen und Navigation (COPI-38, COPI-43)

Die angemeldeten Seiten laufen im Rahmen des Prototyps (`.cowork/prototyp/Design.html`): **am Desktop** (ab 1024 px)
eine Sidebar mit Wortmarke, Instanzname, fünf Einträgen und unten Dark Mode und Abmelden; **mobil** nur die
Navigation als feste Tab-Leiste unten, darüber im Seitenkopf der Instanzname und ein runder Dark-Mode-Knopf. Ein
Markup für beide Größen, eine Navigation. Die Einträge liefert `navigation()` (`src/server/navigation.ts`, eine reine
Funktion); eine Seite übergibt `nav: navigationFuerZugang('<seite>', zugang)`.

| Eintrag | Ziel |
| --- | --- |
| Übersicht | `/` |
| Nachrichten | `/chat` mit dem Recht `chat_nutzen` (jede Rolle), sonst ausgegraut; Zahl ungelesener Chats und Postfach-Zeilen (E4, COPI-112) |
| Module | **ausgegraut**, kommt mit E5 |
| Meldungen | `/meldungen` |
| Mehr | `/mehr`: Agenten, Zeitplan, Einstellungen, Einladen (nur mit dem Recht), Abmelden |

- **Ausgegraut heißt: kein Link.** Module (und der Chat ohne Recht) stehen da, damit der Rahmen aussieht wie geplant,
  sind aber nicht fokussierbar und für Screenreader „folgt" — keine Seite, die auf eine `404` führt. Auf den Seiten unter „Mehr" ist
  „Mehr" markiert, wie im Prototyp bei den Einstellungen.
- **Ein Link ist keine Zugriffsregel.** Die Route prüft selbst (Tor, Rechte). Die Navigation zeigt nur, was diese Prüfung
  ohnehin durchlässt, und nutzt dafür dieselbe Regel (`hatRecht`): „Einladen" steht nur bei Konten mit dem Recht
  `einladen`.
- **Abmelden ist ein Formular** (`POST /abmelden`, die vorhandene Route), kein Link: ein GET dürfte nichts ändern. Am
  Desktop in der Sidebar, mobil unter „Mehr". Ohne Sitzung gibt es keins.
- **Neue Seite in die Navigation:** in `HAUPT` oder `MEHR` (`navigation.ts`) und in `test/navigation.test.ts`
  eintragen; ein neues Symbol in `views/partials/symbol.eta`.
- **Erweiterungen (COPI-193):** Ein Modul kann über `AppAbhaengigkeiten.erweiterungen` Routen (nur `GET`/`HEAD`) und höchstens
  einen Navigationseintrag anmelden: am Desktop an Position 2 hinter „Übersicht", mobil unter „Mehr", die Tab-Leiste bleibt
  bei fünf Plätzen. Im Kundenimage ist die Liste leer, dann ändert sich nichts. Regeln und Beispiel: `docs/erweiterungen.md`.
- **Am Desktop kein „Mehr" (COPI-108, Entscheidung Stefan, bewusste Abweichung vom Prototyp):** Die Sidebar zeigt die
  Einträge von „Mehr" (Benutzer, Agenten, Zeitplan, Einstellungen, Einladen) direkt als zweite Gruppe „Verwaltung"
  (`nav.mehr`, dieselbe Rechte-Regel), „Mehr" steht nur noch in der mobilen Tab-Leiste (`nurMobil`). `/mehr` bleibt
  erreichbar. Geprüft in `test/navigation.test.ts` und `test/verwaltungsnav.test.ts`.
- **Rückweg auf Unterseiten (COPI-100):** Jede Seite unterhalb der fünf Haupteinträge übergibt dem Seitenkopf
  `zurueck: { href, ziel }`. Mobil erscheint dann links neben dem Titel der runde Zurück-Knopf des Prototyps (in der
  installierten App gibt es keine Browserleiste); am Desktop führen Sidebar, Brotkrume und Listenspalte zurück. Die
  Karten der Übersicht hängen `?von=uebersicht` an, dann führt der Knopf zur Übersicht statt zur Liste
  (`src/module/rueckweg.ts`, nur dieser eine Wert zählt). Geprüft in `test/rueckweg.test.ts` und den Modultests.
- **Seiten aktualisieren sich selbst (COPI-105):** Übersicht, Meldungen und alle Modulseiten übergeben dem Seitenkopf
  `aktualisieren: 60` (→ `data-aktualisieren`) und zeigen „Stand: …". `assets/js/pwa.js` lädt sie neu, sobald der
  Stand älter als 60 s ist — geprüft alle 15 s und sofort beim Zurückkehren in die App. Nie, solange die Seite verborgen
  ist, das Gerät offline ist oder ein Formular bearbeitet wird (Fokus in einem Feld oder ein Feld geändert). Gecacht
  wird nichts (`no-store`, der Service Worker hat keinen `fetch`-Handler). Seiten mit Eingaben oder Einstellungen
  bekommen `aktualisieren` nie. Tests: `test/pwa-skript.test.ts`, `test/aktualisieren.test.ts`, die Modultests.

### Dark Mode (COPI-43)

Der Schalter „Dark Mode" ist ein Formular (`POST /darstellung`, `hell` oder `dunkel`), **kein Skript**. Das Cockpit
merkt sich die Wahl ein Jahr lang im Browser (Cookie `__Host-darstellung`, `HttpOnly`, `SameSite=Lax` — die Wahl hängt
am Browser, nicht am Konto) und setzt sie beim Ausliefern jeder HTML-Seite als `data-theme` auf `<html>` (ein
`onSend`-Haken vor dem ETag, mit `Vary: Cookie`). Ohne Wahl folgt die Seite dem Gerät. Der Rücksprung geht nur auf
eine eigene Seite, sonst zur Übersicht. Beide Knöpfe („Dark Mode", „Light Mode") stehen im Markup; welcher sichtbar
ist, entscheidet das CSS über die Variante `dunkel:`.

### Theme-Werte an einer Stelle

Alle Farben und Schriften stehen oben in `assets/css/input.css`, im Block `@theme static`: **je Farbe ein Wert**,
`light-dark(hell, dunkel)` oder einer für beide (seit COPI-43; vorher ein zweiter Block für Dunkel). Welcher gilt,
entscheidet `color-scheme`: ohne Wahl das Gerät, sonst der Dark-Mode-Schalter. Die Namen erscheinen als Klassen
(`bg-page`, `text-ink-2`, `border-line`). `light-dark()` verlangt Safari 17.5, Chrome 123 oder Firefox 120.

Abweichungen vom Prototyp sind reine **Kontrast-Korrekturen** (WCAG AA), im Kopf der Datei begründet:
`ink-3` hell `#9aa1af → #667085` und dunkel `#767c8a → #8a90a0`, `ok` hell `#1c8a4b → #187a41`,
`warn` hell `#a8620a → #9a5808`. Eingabefelder tragen den dunkleren Rand `field-line` (mindestens 3 : 1 gegen die
Fläche); die helle Kartenlinie des Prototyps bliebe für ein Formularfeld zu blass. Der Primärknopf ist seit COPI-214 in beiden Modi Orange `#ff6d20` mit Navy-Schrift `#000b20` (Weiß auf Orange erreicht
nur 2,8 : 1; vorher `#2954e0` mit weißem Text); die Seitenleiste ist in beiden Modi Navy (`--color-side*`). Eingaben haben auf dem Telefon 16 px, damit iOS nicht in das Feld
hineinzoomt.

### Barrierefreiheit (Grundprüfung)

- **Beschriftung:** jedes Formularfeld hat ein `<label for>` mit passender `id` (Test über alle gerenderten Seiten).
- **Fokus:** jedes bedienbare Element zeigt einen 2-px-Rahmen in `focus` (hell `#ed651e`, dunkel `#ff8a4c`; vorher `#2954e0` bzw. `#7da0ff`); ein
  Sprunglink „Zum Inhalt springen" führt an den Kopf vorbei.
- **Kontrast:** `test/kontrast.test.ts` liest die Farben aus `input.css` und misst jedes verwendete Paar in beiden
  Modi: Text mindestens 4,5 : 1, Feldrand und Fokus mindestens 3 : 1.
- **Meldungen:** Fehler sind `role="alert"`, Erfolg `role="status"`; das Symbol ist `aria-hidden`.

### Sicherheits-Header und CSP (COPI-93)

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
