# Protokoll: Umsetzung

[Zurück zum Handbuch](../../README.md)

## Protokoll

Jede sicherheitsrelevante Änderung im Zugang hinterlässt einen Eintrag in
`cockpit.protokoll` (Migration `0009_protokoll`). Damit lassen sich
Wechsel und Entsperrungen nachvollziehen. Eine Seite für das ganze Protokoll gibt es nicht; Mein Konto → Verwalten
zeigt unter „Letzte Änderungen“ die fünf jüngsten Einträge, die das eigene Konto selbst ausgelöst hat, aus sechs Arten
(`VERLAUF_ARTEN` in `src/auth/faktoren.ts`): zweiter Faktor eingerichtet, hinzugefügt oder entfernt, Ersatzcodes erneuert,
Ersatzcode verwendet, Passwort geändert.

**Nur anhängen.** Trigger in der Datenbank lassen `UPDATE`, `DELETE` und
`TRUNCATE` scheitern (`protokoll_nur_anhaengen`), auch für die Anwendung und ohne
Ausnahme oder Markierung — anders als beim Betreuer: ein Protokoll, das sich
„bewusst" ändern ließe, wäre keines. Es gibt keinen Fremdschlüssel auf `user`,
ein verfallenes Konto lässt seine Einträge stehen. Geschrieben wird nur über
`protokollSchreiben` (`src/auth/protokoll.ts`); ein Test stellt sicher, dass keine
andere Datei die Tabelle anfasst.

**Was drinsteht** (eine Auswahl; alle Arten nennt `PROTOKOLL_ARTEN` in `src/auth/protokoll.ts`):

| Art | Wann | Akteur | Ziel | Einzelheiten |
| --- | --- | --- | --- | --- |
| `konto_angelegt` | Erststart oder Einladung eingelöst | `erststart`, `einladung` | das Konto | `weg`, `rolle` |
| `einladung_erzeugt` | Einladung angelegt | Konto des Einladenden | — | `rolle`, `einladung_id` |
| `einladung_eingeloest` | Einladung eingelöst | `einladung` | — | `einladung_id`, `rolle` |
| `anmeldung_erfolgreich` | Anmeldung vollständig (Code geprüft, bei einem Konto ohne Faktor das Passwort) | das Konto | — | `schritt`, `faktor` |
| `anmeldung_fehlgeschlagen` | falsches Passwort oder falscher Code bei bekanntem Konto | `system` | das Konto | `schritt` |
| `sperre_ausgeloest` | Ratenbegrenzung greift bei bekanntem Konto | `system` | das Konto | `sperre` |
| `zweiter_faktor_eingerichtet` | erste Aktivierung des Faktors | das Konto | — | `faktor` |
| `ersatzcode_verwendet` | Ersatzcode eingelöst | das Konto | — | — |
| `abmeldung` | Abmelden mit Sitzung | das Konto | — | — |
| `konto_verfallen` | 72-h-Verfall | `system` | das Konto | — |
| `betreuer_uebergeben` | Betreuerwechsel | `konsole` | neuer Betreuer | `von`, `an`, `bisherige_rolle` |
| `erststart_token_erzeugt` | neues Erststart-Token (Start ohne Benutzer, Server-Kommando) | `system`, `konsole` | — | — |
| `konto_entsperrt` | Server-Kommando `entsperren` oder „Zweiten Faktor zurücksetzen": Faktoren entfernt, Sitzungen beendet, Passwort entwertet | `konsole` bzw. das handelnde Konto | das Konto | `rolle`, aus der Oberfläche dazu `weg: oberflaeche` |
| `name_geaendert` | Name eines Kontos geändert | das handelnde Konto | das Konto | — |
| `rolle_geaendert` | Rolle eines Kontos geändert | der Betreuer | das Konto | `von`, `an` |
| `konto_entfernt` | Konto entfernt | das handelnde Konto | das Konto | `rolle` |
| `einladung_zurueckgezogen` | offene Einladung zurückgezogen oder mit dem Konto ihres Absenders verfallen | das handelnde Konto | — | `einladung_id`, `rolle` |
| `sitzungen_beendet` | beim Entfernen eines zweiten Faktors endeten andere Sitzungen; beim Passwortwechsel steht die Zahl an `passwort_geaendert` | das Konto | — | `anzahl` |
| `email_aenderung_beantragt` | neue E-Mail-Adresse beantragt; die Adresse steht nicht im Protokoll | das handelnde Konto | das Konto | — |
| `email_geaendert` | neue E-Mail-Adresse per Link bestätigt | `email_bestaetigung` | das Konto | — |
| `zugang_wiederhergestellt` | Link aus `entsperren` eingelöst, neues Passwort gesetzt | `wiederherstellung` | das Konto | — |
| `api_token_erzeugt` | Server-Kommando `api-token-erzeugen` (Agenten-API) | `konsole` | `api_token_<nr>` | `token_id`, `name` |
| `api_token_widerrufen` | Server-Kommando `api-token-widerrufen` | `konsole` | `api_token_<nr>` | `token_id` |
| `api_zugriff_abgelehnt` | Agenten-API: widerrufener Zugang oder fehlendes Recht; je Zugang und Grund höchstens einmal je Stunde | `api_token_<nr>` | — | `token_id`, `grund` (`widerrufen`, `scope`), `scope` |
| `update_beantragt` | Update-Antrag gestellt; die Digests stehen unveränderlich in der Zeile des Antrags | das Konto des Betreuers | — | `eingriff_id` |
| `update_zurueckgezogen` | noch nicht freigegebener Antrag zurückgezogen | das Konto des Betreuers | — | `eingriff_id` |
| `update_freigegeben` | der Admin-Agent meldet die Freigabe mit Ziel-Digest und Ziel-Version | `api_token_<nr>` | — | `eingriff_id` |
| `update_gestartet` | der Admin-Agent beginnt das Update (`laeuft`) | `api_token_<nr>` | — | `eingriff_id` |
| `update_erledigt` | ein Cockpit mit Ziel-Digest und Ziel-Version hat sich beim Start gemeldet: der Erfolgsbeleg | `system` | — | `eingriff_id` |
| `update_fehlgeschlagen` | der Admin-Agent meldet das Update als gescheitert | `api_token_<nr>` | — | `eingriff_id` |
| `vorgang_uebernommen` | ein Vorgang eines Moduls übernommen; Modul und Vorgang stehen unveränderlich in der Zeile der Sperre | das handelnde Konto | — | `vorgang_sperre_id` |
| `vorgang_zurueckgegeben` | eine Übernahme zurückgegeben, auch durch Betriebs-Admin oder Betreuer | das handelnde Konto | wer übernommen hatte | `vorgang_sperre_id` |
| `erscheinungsbild_geaendert` | App-Symbol hochgeladen oder auf den Standard zurückgesetzt | das handelnde Konto | — | `weg` (`hochgeladen`, `zurueckgesetzt`), `app_symbol_id` |

**Was bewusst nicht drinsteht.** Weil sich ein Eintrag nie mehr entfernen lässt
(auch nicht auf Antrag), gilt Datensparsamkeit schon beim Schreiben:

- **Keine Adresse, kein Token, kein Passwort, keine IP** — nur Kennungen und feste
  Begriffe. `pruefeEreignis` erzwingt das: Kennungen bis 40 Zeichen aus
  `A–Z a–z 0–9 _ -` (eine Konto-ID passt, eine Adresse, IP, ein Satz oder ein
  Token mit 43 Zeichen nicht) und eine feste Liste erlaubter Schlüssel. Einzige
  Ausnahme ist der Text einer `modul_meldung`, den ein Modul selbst verantwortet.
- **Unbekannte Adressen hinterlassen nichts**, und Sperren einer IP oder einer
  unbekannten Adresse ebenso. Sonst gäbe das Protokoll Auskunft über Adressen, und
  ein Angreifer könnte die nicht abräumbare Tabelle mit erfundenen Adressen füllen.
  Während einer Sperre abgewiesene Versuche schreiben ebenfalls nichts: je Sperre
  ein Eintrag, je Konto höchstens einer je 15 Minuten.
- **Blockierte und abgewiesene Aufrufe** (fremde Herkunft, erfundenes Token, nicht
  erlaubte Rolle) schreiben nichts. Ebenso ein **fehlendes, kaputtes oder unbekanntes
  Token der Agenten-API**: der Endpunkt ist offen erreichbar und würde die nicht
  abräumbare Tabelle mit Rauschen füllen (siehe „Agenten-API").

**Transaktion.** Wo die Anwendung ohnehin eine eigene hat — Einladung anlegen und
einlösen, Konto-Verfall, Betreuerübergabe —, läuft der Eintrag in **derselben
Transaktion**: scheitert er, gilt die Änderung nicht (Tests erzwingen das mit
einem absichtlich scheiternden Eintrag). Wo Better Auth die Änderung macht —
Anmeldung, zweiter Faktor, Abmeldung, Konto anlegen —, folgt der Eintrag
unmittelbar danach; ein Fehler dabei wird laut geloggt (`Protokoll: Eintrag …
konnte nicht geschrieben werden`), bricht aber weder Anmeldung noch Abmeldung ab.
Bewusst akzeptiert: Ein Absturz genau zwischen Änderung und Eintrag lässt dort
einen Eintrag fehlen; eine gemeinsame Transaktion über die Bibliotheksgrenze ist
nicht erreichbar.

**Zeitunterschied gemessen.** Ein Eintrag beim falschen Passwort entsteht nur für
bekannte Konten. Gemessen (300 Anfragen je Seite, feste Uhr, Zähler geleert):
bekannt gegen unbekannt +1,3 bis +1,4 ms im Median, ohne tatsächliches Schreiben
+1,0 ms, bei einer Streuung (p10 bis p90) von mehreren Millisekunden und höchstens
fünf Versuchen je Adresse in 15 Minuten. Das Schreiben trägt rund 0,3 ms bei. Das
ist zu klein, um daraus ein Konto abzulesen, und als akzeptiert festgehalten.

**Eine neue Art** braucht drei Dinge: den Eintrag in `PROTOKOLL_ARTEN`, eine
Migration, die sie in `cockpit.protokoll_art` einträgt, und einen Test, der sie
„genau einmal" nachweist. Seit Migration `0019_protokoll_arten` sind die
Arten eine Tabelle, auf die `protokoll.art` per Fremdschlüssel verweist (Name weiter
`protokoll_art_bekannt`) — vorher eine Liste in einer CHECK-Bedingung, die jede
Migration hin und zurück vollständig wiederholen musste. Jetzt heißt es:
`INSERT INTO cockpit.protokoll_art (art) VALUES ('neue_art') ON CONFLICT (art) DO NOTHING`,
zurück ein `DELETE` derselben Art, soweit kein Eintrag sie nutzt (das Protokoll lässt
sich nicht bereinigen; eine genutzte Art bleibt stehen). Ein Test vergleicht die
Tabelle mit `PROTOKOLL_ARTEN`.

**Testdatenbank.** Das Protokoll lässt sich nicht abräumen, die Testdatenbank
wächst also von Lauf zu Lauf; die Tests zählen deshalb nie „alle Einträge",
sondern die seit einer Marke (`protokollMarke`, `protokollSeit` in `test/hilfen.ts`).
Zurücksetzen: `DROP DATABASE cockpit_test`, der nächste Lauf legt sie neu an.

**Aufbewahrung** und ein Löschkonzept sind offen. Dass sich
Einträge nicht entfernen lassen, ist der Grund für die Datensparsamkeit oben.

Schema-Änderungen an den Better-Auth-Tabellen nicht von Hand pflegen, sondern
neu erzeugen und in eine Migration übernehmen:

```bash
npx auth@latest generate --config src/auth/auth.ts
```
