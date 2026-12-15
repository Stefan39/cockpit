# Agenten-Detailseite

[Zurück zum Handbuch](../README.md)

## Agenten-Detailseite (COPI-113)

Jede Karte unter `/agenten` öffnet `/agenten/<schlüssel>` — der Schlüssel sind die ersten 16 Hex-Zeichen von SHA-256 der
Kennung: die Kundensicht zeigt die Kennung nirgends, auch nicht in einem Link (COPI-38). Ein entfernter Agent bleibt
erreichbar. Reiter als Links (`?bereich=`), ohne Skript:

| Bereich | Was | Wer |
| --- | --- | --- |
| Steckbrief | Kennzahlen (offene Mails, Nachrichten 7 Tage, Kosten des Monats, letzte Meldung), Grenzen, Zeitplan, Module, Zuletzt | jeder; Kennung, Version und Kosten nur mit `technik_sehen` |
| Chats | Gespräche: mit anderen Agenten (Kanal-Art `agent`, nur lesen), dazu Team-Kanal und **eigener** Assistenten-Kanal, wenn der Agent dort schrieb | Agentenkanäle nur mit `technik_sehen`; fremde Assistenten-Kanäle nie |
| Mails | Zeilen der Module mit `agent: <kennung>` und `posteingang:` | nur Module, die das Konto sieht |
| Protokoll | letzte 30 Tage: Mails, Übernahmen, Nachrichten zwischen Agenten, Befunde seiner Wachen und **gemeldete Ereignisse** (COPI-114, `POST /intern/agenten/ereignis`; `?art=` filtert, bei Ereignissen `?stufe=`) | Sicht der Seite Meldungen, Ereignisse für Kunden nur kundensichtbar im Klartext; **keine Container-Logs** (ADR) |
| Verbrauch | Kosten des Monats, je Tag (30 Tage), je Modell, aus Einsätzen mit `agent` | nur `technik_sehen` |

Die Zuordnung kommt aus Meldungen (Migration 0037): `agent` am Befund (gehört zur Wache), am KI-Verbrauch und an der
Antwort des Koordinators, `agent:` im Modul-Block, und `POST /intern/chat/agenten` für Nachrichten zwischen Agenten
(`docs/agenten-api.md`). Was ein Agent getan hat, meldet er selbst als Ereignis (COPI-114, Migration 0039, höchstens 50 je
Agent und Stunde); der Steckbrief zählt die gemeldeten Fehler der letzten sieben Tage.
