# Agenten und Zeitplan

[Zurück zum Handbuch](../README.md)

## Agenten und Zeitplan (Epic E3, COPI-38)

Zwei Seiten, beide **nur lesend**: **Agenten** (`/agenten`) zeigt je Agent Rolle und Grenzen, **Zeitplan** (`/zeitplan`)
alle Takte, je Agent unter seiner Rolle. Sie zeigen, was der Admin-Agent per `PUT /intern/agenten` gemeldet hat
(siehe „Inventar melden"); oben steht der Stand („gemeldet vor 5 Minuten"), ohne Inventar ein Leerzustand. Den
Zeitplan ändern, Agenten pausieren oder fortsetzen sind Eingriffe über `cockpit.eingriff` und kommen später.

| Sicht | Wer | Was sie zeigt |
| --- | --- | --- |
| Kunde | jedes angemeldete Konto — auch eines mit unbekannter Rolle | Rolle, Grenzen, Zeitplan |
| Betreuer | Recht `technik_sehen` (nur der Betreuer) | zusätzlich **Kennung und Version** der Agenten |

- **Der Unterschied liegt in der Form der Daten** (`src/status/agenten.ts`): die Karte der Kundensicht hat kein Feld für
  Kennung und Version, sie kann sie also nicht zeigen. Der Zeitplan ist für alle Rollen derselbe Inhalt. `technik_sehen`
  ist ein eigenes Recht und nicht `rohbefunde_sehen` (Übersicht): es sind zwei verschiedene Dinge.
- **`rolle`, `grenzen` und `zeitplan` sind Klartext für den Kunden.** Das Inventar kennt keine Sichtbarkeit je Agent
  (anders als ein Befund mit `kundensichtbar`); der Vertrag mit dem Admin-Agenten ist deshalb, dort nichts
  Internes hineinzuschreiben. Wer die Seite vorerst nur dem Betreuer geben will, ändert die Sicht in
  `src/server/routes/agenten.ts`.
- **Grenzen in Betriebssprache:** Ja/Nein für einen Schalter, Zahlen mit deutscher Schreibweise (`5.000`, `0,5`), Text
  unverändert; sortiert nach Namen. Die Agenten sind nach Rolle sortiert, die Takte in der Reihenfolge der Meldung.
- **Alles wird maskiert, nichts verlinkt** (Text vom Agenten kann Fremdtext enthalten). Die Seiten sind `no-store`; die
  Sicht kommt bei jeder Anfrage aus der **frisch gelesenen** Rolle, ein entzogenes Recht wirkt sofort.
- **Das Cockpit rechnet nichts aus dem Zeitplan:** `wann` ist Freitext („täglich 07:00"), kein Cron, kein „nächster
  Lauf" (ADR 4).

Getestet in `test/status-agenten.test.ts` (die reinen Funktionen), `test/agenten-seiten-datenbank.test.ts` (die Seiten
je Rolle, mit echten Sitzungen), `test/layout.test.ts` und `test/kontrast.test.ts` (Vorlagen und Farbpaare).

## Freigaben der Repo-Wache

In der Navigation steht unter **Betrieb** zusätzlich **Freigaben**, wenn die Instanz an eine Repo-Wache angebunden ist und das Konto
das Recht „Technik sehen“ hat. Dort liegen die Entwürfe ihrer Agenten, die auf eine Freigabe warten; die Zahl am Eintrag zählt sie.
Antwortentwürfe aus den Modulen stehen nicht hier, sondern im Posteingang.

## Die Seite eines Agenten: was nur der Betreuer sieht

Ein Klick auf eine Karte öffnet die Seite des Agenten. Was alle dort sehen, steht im
[Handbuch für Benutzer](../benutzer/agenten-detail.md). Mit dem Recht „Technik sehen“ kommt hinzu:

- im Kopf **Kennung und Version** des Agenten;
- im Steckbrief die Kennzahl **Kosten** des laufenden Monats;
- unter **Chats** auch die Gespräche der Agenten untereinander, nur zum Lesen;
- im Protokoll der Filter **Agent ↔ Agent**;
- der Reiter **Verbrauch**: Kosten, Einsätze und Tokens des Monats, Kosten je Tag und je Modell. Gezählt wird, was mit der Kennung des
  Agenten gemeldet wurde.

Wie die Daten zugeordnet werden: [Übersicht, Meldungen und Agenten](../entwickler/technik/uebersicht.md#agenten-detailseite).
