# Freigabe für die Betreuung und Vertretung: Umsetzung

[Zurück zum Handbuch](../../README.md)

## Betreuer-Zugriff auf Fachmodule

Module und agent-blueprints gelten für jede Kundeninstanz. Dort ist der Kunde **Betriebs-Admin** und Verantwortlicher
für seine Daten, die Betreuung hat der **Betreuer**. Entscheidung vom 09.10.2026: **Ob der Betreuer die Fachdaten eines
Moduls sieht, legt der Betriebs-Admin fest** — je Modul, Standard „kein Zugriff", jede Änderung protokolliert.

| Stufe | Der Betreuer … |
| --- | --- |
| `aus` (Standard) | sieht das Modul nirgends: Navigation, Liste, Detail, Übersicht, Posteingang, Anhänge — dieselbe neutrale 404 wie ohne Rolle |
| `lesen` | sieht Inhalte, Sperren und Entscheidungen, aber ohne Aktionen; eine Aktion endet mit 403 und einem Hinweis; offene Freigaben erscheinen nicht als seine Aufgaben |
| `entscheiden` | darf zusätzlich übernehmen, freigeben und entscheiden wie ein Betriebs-Admin |

- **Technische Module** (`art: betrieb` im Block: Server-Zustand, KI-Verbrauch) sieht der Betreuer immer; ohne sie kann
  er nicht betreuen. Für sie gibt es keine Stufe. Ein **Fachmodul** (Standard, `art: fach`) muss in `rollen` mindestens
  eine Kundenrolle nennen, sonst lehnt das Einspielen es ab — `betreuer` in `rollen` gilt für Fachmodule nicht mehr.
- **Token der Agenten bleiben gültig.** Eine niedrigere Stufe widerruft keine Token, auch nicht die, die der Betreuer mit
  `entscheiden` erzeugt hat: Laufende Agenten blieben sonst stehen. Die Seite nennt je Modul die Zahl der gültigen Zugänge und führt zu
  „Einrichten“, wo der Betriebs-Admin sie widerruft ([Agenten einrichten](module.md#agenten-einrichten)).
- **Wer setzt:** der Betriebs-Admin unter Verwaltung → Betrieb und Daten → Betreuung (`/verwaltung/betrieb/betreuung`, `POST
  /einstellungen/betreuer-zugriff`,
  Recht `betreuer_zugriff_freigeben`, Herkunft Pflicht). Der Betreuer eines Kunden sieht die Seite nicht; auf der Betreiber-Instanz
sieht und setzt sie der Hauptbetreuer (eine weitere Betreuer-Person auch dort nicht). Das Recht gehört
  zu denen, die er nicht per Konstruktion hat (`NIE_FUER_BETREUER` in `src/auth/berechtigung.ts`, mit der Benutzerverwaltung und
`rollen_verwalten`). Auf der
  Betreiber-Instanz (`COCKPIT_BETREIBER_INSTANZ=ja`) hat der Hauptbetreuer das Recht und setzt die Stufe selbst;
  das Server-Kommando `modul-freigabe` ist entfallen (frühere Einträge stehen weiter als `konsole` im Protokoll).
- **Nachweis:** `cockpit.modul_betreuer_zugriff` (Migration 0048), nur anhängen — die jüngste Zeile je Modul gilt —,
  dazu der Protokolleintrag `betreuer_zugriff_geaendert` in derselben Transaktion. Beim Update auf diese Version bekommt
  jedes schon aktive Modul einmal `entscheiden` (Weg `migration`): bis dahin sah der Betreuer alles, so bleibt eine
  bestehende Instanz unverändert. Eine neue Instanz startet ohne Zeilen, also mit `aus`.

Getestet in `test/modul-sichtbarkeit.test.ts` (alle Rollen und Stufen), `test/betreuer-zugriff-datenbank.test.ts`
(Speicher, Seiten, Aktionen, Einstellungen), `test/cli-modul-datenbank.test.ts` und `test/berechtigung.test.ts`.

## Personen der Betreuung sperren

Auf derselben Seite (**Verwaltung → Betrieb und Daten → Betreuung**) steht oberhalb der Modulfreigaben der Abschnitt „Personen der
Betreuung“: der Hauptbetreuer und weitere Personen, die er eingeladen hat, mit Zugang und Stand.

- **Sperren** gibt es nur bei einer weiteren Person (`POST /verwaltung/betrieb/betreuung/personen/:id/sperren`, Recht
  `betreuer_zugriff_freigeben`, Herkunft Pflicht). Sie hat mit der nächsten Anfrage keinen Zugang mehr, auch nicht mit offener Sitzung.
  Die Sperre gilt dauerhaft und steht im Protokoll (`betreuer_gesperrt`).
- **Der Hauptbetreuer** lässt sich hier nicht sperren; er wechselt nur über die Übergabe am Server.
- **Mails an alle Betriebs-Admins:** „Betreuer-Person gesperrt“ und „Neue Person in der Betreuung“
  ([Weitere Betreuer-Personen](../../betreuer/betreuung.md)).

## Vertretung auf Zeit

Ein Betriebs-Admin kann einer Person der Betreuung für höchstens 30 Tage die Rechte des Betriebs-Admins erteilen (`VERTRETUNG_RECHTE`),
etwa Benutzerverwaltung, eigene Rollen und Einladungen. Je Person gibt es höchstens eine laufende Vertretung.

### Was die Vertretung nicht gibt

- **Freigabe der Fachdaten** (`betreuer_zugriff_freigeben`): bleibt beim Betriebs-Admin. Die vertretende Person sieht Fachmodule nur nach
  dessen Freigabe und erreicht die Seite nicht, auf der Vertretungen erteilt und beendet werden. Sie kann ihre Vertretung also weder
  verlängern noch weitergeben.
- **Reichweite bei Konten:** wie beim Betriebs-Admin. Die Person bearbeitet Mitarbeiter und lädt Mitarbeiter ein, keine Betriebs-Admins.
- **Eigene Rollen,** die sie anlegt oder vergibt, enthalten höchstens die Rechte des Betriebs-Admins, nie Rechte der Betreuung wie
  `technik_sehen`.
- **Link zur Wiederherstellung:** Sie sieht ihn nie. Er geht nur per Mail an das Konto selbst; ohne Mailversand lässt sich der zweite
  Faktor dort nicht zurücksetzen.

**Umweg über Einladungen:** Die Person kann Mitarbeiter einladen, und Mitarbeiter sehen die Fachmodule ihrer Rolle. Das ist ein Weg zu
Fachdaten, den die Vertretung selbst nicht hat. Deshalb meldet die Sicherheitsmail „Aktion der Vertretung des Betriebs-Admins“ jede
Einladung, jedes Zurücksetzen eines zweiten Faktors und jede beantragte neue E-Mail-Adresse an alle Betriebs-Admins (wer, was, welches
Konto; ohne Link). Die vertretende Person bekommt zu ihren eigenen Aktionen weder Mail noch Push.

### Erteilen

Zur Wahl stehen nur Betreuer-Personen mit Zugang, die nicht schon vertreten. Der genannte Tag gilt noch ganz; das Feld nennt den
spätesten möglichen. Erteilen verlangt [frische Anmeldung](anmeldung.md#bestätigung-direkt-in-der-aktion), Beenden nicht. Die Rechte gelten mit der nächsten Anfrage, und die Kopfzeile der Person zeigt „Vertretung bis …“. Sie und alle
Betriebs-Admins bekommen die Mail „Vertretung des Betriebs-Admins erteilt“.

### Ende

- **Von selbst:** mit Ablauf des Tages. Es gibt keinen Takt; geprüft wird bei jeder Anfrage.
- **Vorzeitig:** über **Beenden**. Die Person und alle Betriebs-Admins bekommen die Mail „Vertretung des Betriebs-Admins beendet“.
- **Sperre oder Übergabe** der Betreuung beenden die Vertretung (`admin_vertretung_beendet`) mit derselben Mail.
- **Ablauf des Zugangs:** Läuft der Zugang der Betreuer-Person ab ([Weitere Betreuer-Personen](../../betreuer/betreuung.md)), hat sie auch
  keine Vertretung mehr.

### Protokoll und Speicherung

- Protokollarten `admin_vertretung_erteilt` (mit dem Ende als Zahl `bis`, Sekunden seit 1970) und `admin_vertretung_beendet`,
  jeweils mit der vertretenden Person als Ziel.
- Tabelle `cockpit.admin_vertretung` (Migration 0067), nie gelöscht. Die Datenbank hält die Grenze von 30 Tagen ein und lässt nach
  dem Erteilen nur noch das Ende einmal setzen.
- Routen: `POST /verwaltung/betrieb/betreuung/vertretung/erteilen` und `POST /verwaltung/betrieb/betreuung/vertretung/:id/beenden`,
  beide mit Herkunftsprüfung und dem Recht `betreuer_zugriff_freigeben`.
- Getestet in `test/admin-vertretung.test.ts` und `test/admin-vertretung-datenbank.test.ts`.
