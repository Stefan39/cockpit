# Freigabe für die Betreuung

[Zurück zum Handbuch](../README.md)

## Betreuer-Zugriff auf Fachmodule (COPI-134)

Module und agent-blueprints gelten für jede Kundeninstanz. Dort ist der Kunde **Betriebs-Admin** und Verantwortlicher
für seine Daten, Stefan der **Betreuer**. Entscheidung Stefan, 09.10.2026: **Ob der Betreuer die Fachdaten eines
Moduls sieht, legt der Betriebs-Admin fest** — je Modul, Standard „kein Zugriff", jede Änderung protokolliert.

| Stufe | Der Betreuer … |
| --- | --- |
| `aus` (Standard) | sieht das Modul nirgends: Navigation, Liste, Detail, Übersicht, Posteingang, Anhänge — dieselbe neutrale 404 wie ohne Rolle |
| `lesen` | sieht Inhalte, Sperren und Entscheidungen, aber ohne Aktionen; eine Aktion endet mit 403 und einem Hinweis; offene Freigaben erscheinen nicht als seine Aufgaben |
| `entscheiden` | darf zusätzlich übernehmen, freigeben und entscheiden wie ein Betriebs-Admin |

- **Technische Module** (`art: betrieb` im Block: Server-Zustand, KI-Verbrauch) sieht der Betreuer immer; ohne sie kann
  er nicht betreuen. Für sie gibt es keine Stufe. Ein **Fachmodul** (Standard, `art: fach`) muss in `rollen` mindestens
  eine Kundenrolle nennen, sonst lehnt das Einspielen es ab — `betreuer` in `rollen` gilt für Fachmodule nicht mehr.
- **Token der Agenten bleiben gültig (COPI-261).** Eine niedrigere Stufe widerruft keine Token, auch nicht die, die der Betreuer mit
  `entscheiden` erzeugt hat: Laufende Agenten blieben sonst stehen. Die Seite nennt je Modul die Zahl der gültigen Zugänge und führt zu
  „Einrichten“, wo Sie sie widerrufen ([Agenten einrichten](module.md#agenten-einrichten-copi-261)).
- **Wer setzt:** der Betriebs-Admin unter Verwaltung → Betrieb und Daten → Betreuung (`/verwaltung/betrieb/betreuung`, `POST /einstellungen/betreuer-zugriff`,
  Recht `betreuer_zugriff_freigeben`, Herkunft Pflicht). Der Betreuer eines Kunden sieht die Seite nicht (COPI-259, F1); auf der Betreiber-Instanz sieht und setzt sie der Hauptbetreuer (eine weitere Betreuer-Person auch dort nicht). Das Recht gehört
  zu denen, die er nicht per Konstruktion hat (`NIE_FUER_BETREUER` in `src/auth/berechtigung.ts`, mit der Benutzerverwaltung und `rollen_verwalten`). Auf der
  Betreiber-Instanz (`COCKPIT_BETREIBER_INSTANZ=ja`, Stefans eigene) hat der Hauptbetreuer das Recht und setzt die Stufe selbst;
  das Server-Kommando `modul-freigabe` ist mit COPI-259 entfallen (frühere Einträge stehen weiter als `konsole` im Protokoll).
- **Nachweis:** `cockpit.modul_betreuer_zugriff` (Migration 0048), nur anhängen — die jüngste Zeile je Modul gilt —,
  dazu der Protokolleintrag `betreuer_zugriff_geaendert` in derselben Transaktion. Beim Update auf diese Version bekommt
  jedes schon aktive Modul einmal `entscheiden` (Weg `migration`): bis dahin sah der Betreuer alles, so bleibt Stefans
  eigene Instanz unverändert. Eine neue Instanz startet ohne Zeilen, also mit `aus`.

Getestet in `test/modul-sichtbarkeit.test.ts` (alle Rollen und Stufen), `test/betreuer-zugriff-datenbank.test.ts`
(Speicher, Seiten, Aktionen, Einstellungen), `test/cli-modul-datenbank.test.ts` und `test/berechtigung.test.ts`.

## Personen der Betreuung sperren (COPI-259)

Unter derselben Seite (**Verwaltung → Betrieb und Daten → Betreuung**) steht oberhalb der Modulfreigaben der Abschnitt „Personen der Betreuung“: der Hauptbetreuer und weitere Personen, die er eingeladen hat, mit Zugang und Stand. Bei einer weiteren Person bieten Sie **Sperren** an (`POST /verwaltung/betrieb/betreuung/personen/:id/sperren`, Recht `betreuer_zugriff_freigeben`, Herkunft Pflicht). Die Person hat dann mit der nächsten Anfrage keinen Zugang mehr, auch nicht mit offener Sitzung; die Sperre gilt dauerhaft und steht im Protokoll (`betreuer_gesperrt`). Der Hauptbetreuer lässt sich hier nicht sperren; er wechselt nur über die Übergabe am Server. Sperrt der Hauptbetreuer eine weitere Person, erfahren Sie es per Sicherheitsmail „Betreuer-Person gesperrt“. Kommt eine neue Person dazu, erfahren Sie es per Sicherheitsmail „Neue Person in der Betreuung“ ([Weitere Betreuer-Personen](../betreuer/betreuung.md)).

Ist eine Person der Betreuung Ihre Vertretung, sehen Sie sie in diesem Abschnitt; siehe [Vertretung auf Zeit](vertretung.md).
