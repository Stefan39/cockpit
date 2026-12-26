# KI-System anbinden

[Zurück zum Handbuch](../README.md)

Im Chat beantwortet der **Assistent** Fragen zum Betrieb. Dahinter steht der Koordinator-Agent, ein Workflow in n8n: Das Cockpit
schickt ihm jede Frage über einen signierten Webhook, er antwortet über die Agenten-API. Ohne diese Anbindung läuft das Cockpit
normal, nur der Assistent fehlt. Der Chat „Team“ geht nie an den Koordinator.

Den vollständigen Vertrag samt Beispielcode für n8n beschreibt die [Koordinator-API](../../koordinator-api.md).

## Eintragen

1. **Geheimnis erzeugen**, je Instanz ein eigenes: `openssl rand -hex 32`.
2. **Werte eintragen.** Mit Docker Compose in die `.env` neben der Compose-Datei, danach das Cockpit neu starten
   (`docker compose up -d cockpit`). In **Coolify** legen Sie dieselben Namen als Umgebungsvariablen des Service an und rollen ihn
   neu aus: Coolify gibt sie an die Container weiter, auch ohne Zeile in der Compose-Datei.

   ```bash
   COCKPIT_KOORDINATOR_URL=https://n8n.example.com/webhook/koordinator
   COCKPIT_KOORDINATOR_SECRET=<das erzeugte Geheimnis>
   COCKPIT_KOORDINATOR_FRIST=120
   ```

   | Variable | Bedeutung |
   | --- | --- |
   | `COCKPIT_KOORDINATOR_URL` | Adresse des Webhooks, mit `http://` oder `https://`; im Docker-Netz auch `http://n8n:5678/webhook/koordinator` |
   | `COCKPIT_KOORDINATOR_SECRET` | gemeinsames Geheimnis, mindestens 32 Zeichen; dasselbe prüft der Workflow |
   | `COCKPIT_KOORDINATOR_FRIST` | freiwillig: Sekunden, bis der Chat eine ausbleibende Antwort meldet (Standard 120) |

   Adresse und Geheimnis gehören zusammen: Mit nur einem von beiden startet das Cockpit nicht.
3. **Token für die Antworten** anlegen. Es erscheint einmal und gehört als Credential in n8n:

   ```bash
   docker compose exec cockpit node dist/cli/index.js api-token-erzeugen --name koordinator \
     --scope chat_antworten --scope zustand_lesen
   ```

4. **Workflow in n8n** einrichten. Er muss:
   - Signatur und Zeitpunkt jeder Anfrage prüfen (höchstens 5 Minuten alt) und sonst mit `401` ablehnen,
   - binnen 5 Sekunden mit `2xx` quittieren, bevor der Agent läuft,
   - über `POST /intern/chat/antwort` mit dem Token aus Schritt 3 antworten.

   n8n braucht dafür `NODE_FUNCTION_ALLOW_BUILTIN=crypto` in seiner Umgebung.

Das Geheimnis beweist n8n, dass die Frage vom Cockpit kommt. Das Token beweist dem Cockpit, dass die Antwort vom Koordinator kommt.
Beide gehören in keinen Workflow-Export, kein Repo und kein Log.

## Prüfen

| Prüfung | Erwartung |
| --- | --- |
| Schritt „KI-System prüfen“ der [Ersteinrichtung](ersteinrichtung.md) | „Der Koordinator-Agent ist angebunden.“ Das heißt nur: Die Werte sind gesetzt |
| Im Chat eine Frage an den Assistenten schicken | Die Antwort erscheint ohne Neuladen |
| `curl -i -X POST https://n8n.example.com/webhook/koordinator` | `401` vom Workflow, kein Agentenlauf |

## Wenn es nicht geht

| Was Sie sehen | Ursache und Abhilfe |
| --- | --- |
| Das Cockpit startet nicht, das Log nennt `COCKPIT_KOORDINATOR_…` | Ein Wert fehlt, die Adresse ist ungültig oder das Geheimnis ist kürzer als 32 Zeichen. Die Meldung nennt die Variable |
| Der Chat sagt, dass kein Assistent angebunden ist | Beide Werte fehlen im Container: `.env` bzw. die Variablen in Coolify prüfen, das Cockpit neu starten |
| „Der Assistent ist gerade nicht erreichbar. …“ | Binnen 5 Sekunden kam kein `2xx`: Adresse prüfen, ob der Workflow aktiv ist und ob er die Signatur annimmt. Das Cockpit wiederholt nicht, die Frage bitte neu stellen |
| Der Chat meldet nach der Frist, dass die Antwort ausbleibt | Der Workflow hat quittiert, aber nicht geantwortet: seinen Lauf in n8n ansehen. Eine spätere Antwort wird noch angenommen |
| In n8n steht `Module 'crypto' is disallowed` | `NODE_FUNCTION_ALLOW_BUILTIN=crypto` fehlt in n8n |
| Die Antwort bekommt `401` oder `403` | Token falsch oder widerrufen (`401`) oder ohne das Recht `chat_antworten` (`403`): neues Token anlegen |
| Die Antwort bekommt `404` oder `409` | Zu dieser `nachricht_id` gibt es keine Frage (`404`) oder schon eine Antwort (`409`): nicht wiederholen |
