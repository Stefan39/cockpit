# Agenten-API (Umsetzung)

[Zurück zum Handbuch](../README.md)

## Agenten-API (Epic E3, COPI-35)

Der Admin-Agent meldet dem Cockpit, statt dass das Cockpit selbst prüft (ADR 4): Befunde, Inventar, Anträge.
Das geschieht per HTTP unter `/intern`, **maschinell mit einem Bearer-Token** und nicht von einem Konto — also
ohne Sitzung und ohne zweiten Faktor. Das ist die **einzige Ausnahme** von „Sitzung und zweiter Faktor vor
jeder Route", und sie liegt auf dem einzigen öffentlich erreichbaren Dienst mit Login. Deshalb ist sie eng
gebaut und mehrfach abgesichert (unten). Endpunkte: `GET /intern/ping` (ein Agent prüft, ob Adresse, Token und
Rechte stimmen), `POST /intern/befund`, `PUT /intern/agenten` sowie `GET /intern/eingriffe`, `GET /intern/eingriffe/:id`
und `POST /intern/eingriffe/:id/status` (siehe unten). Den Update-Antrag stellt der Betreuer unter Verwaltung → Updates
(COPI-40); der Agent holt ihn über die Agenten-API ab und meldet seinen Stand (COPI-41).

**Der Vertrag steht in [`docs/agenten-api.md`](../../agenten-api.md)** (COPI-42): Zugang, Antworten und Fehler, Befunde
und Wachen samt der Regel „wann eine Wache ausbleibt", Versions-Wache, Inventar, Update-Anträge mit dem Ablauf für das
Werkzeug `cockpit-update`, Protokoll. Er ist so geschrieben, dass die Agenten-Seite (`agent-blueprints`) keinen Blick in
diesen Code braucht; wer hier eine Route ändert, ändert ihn mit. Hier steht, wie die API innen abgesichert ist.

| Recht | Wofür | Ticket |
| --- | --- | --- |
| `befund_schreiben` | Befunde und Herzschlag der Wachen melden (`POST /intern/befund`) | COPI-36 |
| `agenten_schreiben` | Inventar der Agenten liefern (`PUT /intern/agenten`) | COPI-38 |
| `eingriff_verwalten` | Anträge lesen und ihren Status setzen (`/intern/eingriffe`) | COPI-41 |
| `chat_antworten` | Agenten schreiben in den Chat: der Koordinator antwortet auf eine Frage (`POST /intern/chat/antwort`), Agenten schreiben einander (`POST /intern/chat/agenten`, COPI-113) | COPI-55 |
| `zustand_lesen` | Koordinator: den Zustand lesen, genau die Kundensicht (`GET /intern/zustand`); Budget-Wache: Verbrauch des Chats (`GET /intern/chat/verbrauch`, COPI-57) | COPI-55 |
| `vorgang_lesen` | Fachagenten: vor jedem Senden an einen Gast fragen, ob ein Mensch den Vorgang übernommen hat (`GET /intern/vorgaenge/sperre`) und ob die Antwort freigegeben ist (`GET /intern/vorgaenge/freigabe`, COPI-90); Aufträge an ein Modul und Ergebnisse lesen (`GET /intern/vorgaenge/auftraege`, COPI-260); offene Erfassungen lesen (`GET /intern/vorgaenge/erfassungen`, COPI-260) | COPI-85 |
| `verbrauch_schreiben` | Werkzeuge (Claude-Code-Hook, Cowork, n8n): KI-Verbrauch melden — Modell und Tokens je Einsatz; die Kosten rechnet das Cockpit aus `cockpit.preis` (`POST /intern/verbrauch`); dazu der tägliche Wechselkurs für die Summe in Euro (`POST /intern/wechselkurs`, COPI-99) | COPI-97 |
| `verbrauch_lesen` | Täglicher Abgleich mit Jira: die Summen des KI-Verbrauchs je Ticket lesen (`GET /intern/verbrauch/tickets`) | COPI-98 |
| `pipeline_verwalten` | Koordinator: Jobs der Entwicklungspipeline anlegen und lesen, abgelaufene Leases aufräumen (`/intern/pipeline/*`, [`docs/pipeline-api.md`](../../pipeline-api.md)) | COPI-145 |
| `modul_schreiben` | Modul-Agenten: was sie im Cockpit auslösen — eine Erfassung (Eingriff `erfassen`) als übernommen quittieren (`POST /intern/vorgaenge/erfassungen/:id/uebernommen`); die offenen Erfassungen liest `vorgang_lesen` (`GET /intern/vorgaenge/erfassungen`); einen Auftrag annehmen und erledigen (`POST /intern/vorgaenge/auftraege/:id/angenommen` und `…/erledigt`) | COPI-260 |

Zugänge legt das Server-Kommando an (`api-token-erzeugen`, `-auflisten`, `-widerrufen`), für den Agenten eines Moduls auch
die Seite „Modul einrichten“ (COPI-261, `src/intern/agent-token.ts`); das Token erscheint genau einmal, gespeichert wird nur
sein SHA-256-Hash, ein Widerruf ist endgültig. Die
Zeitlogik einer Wache (`wachenZustand`, `src/status/zustand.ts`) ist eine reine Funktion mit dem Zeitpunkt als Parameter:
das Cockpit rechnet beim Ansehen, ob eine Wache ausgeblieben ist — ohne Scheduler.

**Messwert je Befund (COPI-83):** `POST /intern/befund` nimmt optional **einen** Hauptmesswert an
(`"messwert": {"wert": 86, "einheit": "%", "max": 100, "warnung": 85}`), streng geprüft wie der Rest (unbekanntes Feld,
unendliche Zahl, leere Einheit, `max` ≤ 0 → `400` mit Feldname) und in der Datenbank noch einmal
(`befund_messwert_form`, Migration 0029, Spalte `befund.messwert jsonb`). Für den Kunden zählt er nur über einen
kundensichtbaren Befund; `GET /intern/zustand` liefert ihn deshalb nur aus dem jüngsten kundensichtbaren Befund (sonst
`null`). Getestet in `test/befund-messwert-datenbank.test.ts`.

**Update-Ziel je Befund (COPI-140):** Versions-Wachen (`version-cockpit`, `version-modul-<kennung>`) melden mit einem gelben
Befund optional das neuere Ziel (`"update": {"art", "ziel", "version", "hinweis", "seit"}`), streng geprüft (Art passt
zur Wache, Digest bzw. voller Commit, Version nur beim Cockpit, nur gelb; sonst `400` mit Feldname, gespeichert wird
nichts) und in der Datenbank noch einmal (`befund_update_ziel_form`, Migration 0049, Spalte `befund.update_ziel jsonb`).
Daraus wird „Update installieren" (unten). Getestet in `test/intern-befund-datenbank.test.ts`.

### Was abgesichert ist

- **Das Tor lässt `/intern` durch, liest aber nie eine Sitzung.** Freigegeben nur, wenn **jede** Schreibweise des
  Pfades (roh, klein, prozent-dekodiert) auf `/intern` zeigt: `/INTERN/x`, `/%69ntern/x`, `/intern%2Fx` und
  `/intern/../api/auth/…` bleiben zu. Ein Cookie schaltet dort nichts frei und kostet keine Abfrage; umgekehrt
  macht das Token nichts außerhalb von `/intern` auf (`/`, `/api/auth/…` bleiben ohne Sitzung zu). Der Routen-Test
  führt die Ausnahme als eigene Kategorie `maschinell` und verlangt, dass jede Route unter `/intern` in ihr steht
  und keine andere.
- **Die Prüfung läuft für das ganze Plugin, vor dem Rumpf.** Ein kaputter Rumpf ohne Token ist ein `401`, kein
  `400`. Routen entstehen nur über den `InternerRouter` und **müssen** ein Recht nennen (oder `null` für „jedes
  gültige Token"); eine Route ohne Rechteprüfung gibt es nicht.
- **Ein gebundenes Token gilt nur für sein Modul (COPI-261, `src/intern/modul-bindung.ts`).** Jede Route nennt ihren
  `modulBezug`: `'keiner'`, `'egal'` (nur `/ping`) oder eine Funktion, die das Modul aus der Anfrage liest
  (`modulAusAbfrage('modul')`, `modulAusSchluessel`). Der Router vergleicht es im `preHandler` und antwortet bei einer
  Abweichung `403 falsches_modul`. Fehlt die Angabe an einer Route eines Aufsatzes ohne Typprüfung, sind gebundene Token dort
  abgelehnt. `test/token-modul-bindung.test.ts` geht jede Route der Routenliste durch. Wer eine Zeile nach Nummer ändert, prüft
  ihr Modul zusätzlich in der Abfrage.
- **Nur ein wohlgeformtes Token löst eine Datenbankabfrage aus** (Präfix, Länge, base64url). Der Vergleich läuft
  über den Hash eines 256-Bit-Zufallswerts.
- **Begrenzung:** je Client-IP höchstens 20 gescheiterte Versuche in 15 Minuten (wer besteht, bekommt die
  Reservierung zurück, ein Agent verbraucht also nie Budget), je Zugang höchstens 300 Anfragen in der Minute.
- **Kein Token im Log:** Fastify loggt keine Kopfzeilen, und unter `/intern` geht nur der Pfad in den Log, nie die
  Abfrage — hängt ein Client das Token versehentlich an (`?token=…`), steht es nirgends. Auch nicht in Antworten
  und nicht im Protokoll.
- **Protokoll (COPI-23):** Erzeugen und Widerrufen stehen in **derselben Transaktion** wie die Änderung. Ein
  widerrufener Zugang, ein fehlendes Recht oder ein falsches Modul (`api_zugriff_abgelehnt`, Grund `widerrufen`, `scope` bzw. `falsches_modul`) ist ein
  Zeichen für ein durchgesickertes Token oder einen Fehler im Agenten und kommt ins Protokoll — je Zugang und
  Grund höchstens einmal je Stunde.

### Bewusste Entscheidungen

- **Der Zähler liegt im Arbeitsspeicher, nicht in der Datenbank** wie bei der Anmeldung. Dort schützt er ein
  Geheimnis, das sich raten lässt, und eine Sperre muss einen Neustart überstehen. Ein Token hat 256 Bit und lässt
  sich nicht erraten; der Zähler schützt hier nur Ressourcen. Ein Neustart setzt ihn zurück, das ist harmlos, und
  ein Datenbankzugriff je Anfrage würde einen Angriff verstärken statt ihn zu bremsen.
- **Ein fehlendes, kaputtes oder unbekanntes Token kommt nicht ins Protokoll.** Es lässt sich nicht bereinigen
  (COPI-23), und der offene Endpunkt würde es mit Rauschen füllen. Der Log der Anwendung zeigt diese Anfragen.
- **Nur JSON.** Das Plugin kennt keinen anderen Inhaltstyp (kein Formular, kein Text): ein anderer ist eine `415`,
  keine Auslegung. Jeder Fehler wird zu einer knappen JSON-Antwort ohne Text der Datenbank.
- **Rechte mit Unterstrich** (`befund_schreiben`), nicht mit Doppelpunkt: sie stehen im Protokoll, und dort passt
  nur eine Kennung.
- **Erreichbarkeit:** `/intern` liegt hinter derselben Adresse wie das Cockpit (Caddy leitet alles außer
  `/webhook/*` und `/n8n/*` an das Cockpit). Läuft der Agent im selben Docker-Netz, lässt sich `/intern/*` am Caddy
  sperren und der Agent spricht `cockpit:3000` direkt an — eine Härtung, keine Voraussetzung. Die Anwendung
  verlässt sich nicht darauf.

Getestet in `test/intern-token.test.ts` (Format, Kopfzeile), `test/intern-ratenbegrenzung.test.ts` (Zähler),
`test/zwei-faktor-tor.test.ts` (die Ausnahme im Tor), `test/api-token-datenbank.test.ts` (Tabelle, Speicher,
Protokoll), `test/intern-zugang-datenbank.test.ts` (echte Anfragen: Antworten, Rechte, Cookie, Protokoll,
Begrenzung, Log, Datenbankausfall) und `test/cli-api-token-datenbank.test.ts` (die Kommandos, bis zu einem Token,
das die API wirklich öffnet). `POST /intern/befund`: `test/status-zustand.test.ts` (die Zeitlogik),
`test/befund-speicher-datenbank.test.ts` (Transaktion, Nebenläufigkeit) und `test/intern-befund-datenbank.test.ts`
(gültig, ungültig, zu groß, ohne Recht, Fälschungsversuche, Fehlerfälle). `PUT /intern/agenten`:
`test/agenten-speicher-datenbank.test.ts` (Ersetzen, Entfernen, alles oder nichts, Nebenläufigkeit) und
`test/intern-agenten-datenbank.test.ts` (dieselben Fälle wie beim Befund, dazu: eine abgewiesene Meldung lässt das
Inventar unangetastet). Eingriffe: `test/intern-eingriffe-datenbank.test.ts` (jede erlaubte und jede verbotene Kante
über die API, kein `erledigt`, fremdes Ziel, doppelter und gleichzeitiger Wechsel, ohne und mit falschem Recht,
`haengt` nach 15 Minuten, Fehlschlag abfragbar, Transaktion).
