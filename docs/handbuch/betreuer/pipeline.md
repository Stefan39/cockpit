# Entwicklungspipeline

[Zurück zum Handbuch](../README.md)

## Entwicklungspipeline: Job-Queue (COPI-145)

Die operative Queue der autonomen Entwicklungspipeline (Epic JAC-732, Konzept TEAM 127172609): Koordinator (n8n) legt Jobs an,
der Runner auf dem Mini-PC holt sie per Lease, meldet und schließt ab. **Der Vertrag steht in
[`docs/pipeline-api.md`](../../pipeline-api.md).**

- **Runner:** `POST /pipeline/claim`, `/heartbeat`, `/event`, `/complete` — eigener Präfix, angemeldet per HMAC über den
  rohen Rumpf mit Zeitstempel (Fenster 5 Minuten, Geheimnis `COCKPIT_PIPELINE_SECRET`). Das Tor lässt den Präfix wie
  `/intern` ohne Sitzung durch; ohne Signatur 401, auch für einen Pfad, den es nicht gibt (`src/pipeline/api.ts`).
- **Koordinator:** `POST /intern/pipeline/jobs`, `GET /intern/pipeline/jobs/:id`, `POST /intern/pipeline/aufraeumen` — Agenten-API
  mit Recht `pipeline_verwalten`. Der Runner kann keine Jobs anlegen.
- **Betreuer:** `pipeline-repo` (YAML von der Standardeingabe) und `pipeline-repos` — Phase, Auto-Merge, Reviewer je Repo.
  Repos auf der Sperrliste (`COCKPIT_AUTO_MERGE_SPERRLISTE`, kommagetrennt, Standard leer) nie mit Auto-Merge.
- **Vergabe** (`src/pipeline/queue.ts`): eine Transaktion mit Advisory-Sperre, `FOR UPDATE SKIP LOCKED`, Lease 15 Minuten;
  `rework` vor `implement`, dann Fälligkeit, Priorität, Alter; höchstens ein Umsetzungsjob je Repo (auch per eindeutigem
  Index); erschöpfte Anbieter bekommen nichts. Abgelaufene Leases räumt jede Vergabe auf (`attempt + 1`, nach
  `max_attempts` `parked`), ein Abo-Limit zählt nicht als Versuch.
- **Tabellen** `cockpit.pipeline_*` (Migration 0051) statt eines eigenen Schemas: die Rolle `cockpit` legt keine Schemas
  an (COPI-66). Audit und Verbrauch nur anhängen, nichts löschen.

Tests: `test/pipeline-queue-datenbank.test.ts` (gleichzeitige Vergaben, Leases, Abschluss, Idempotenz),
`test/pipeline-api-datenbank.test.ts` (Signatur, Replay-Fenster, Endpunkte), `test/pipeline-signatur.test.ts`,
`test/cli-pipeline-datenbank.test.ts`.
