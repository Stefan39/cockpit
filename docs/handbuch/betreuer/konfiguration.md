# Voraussetzungen und Umgebungsvariablen

[Zurück zum Handbuch](../README.md)

## Voraussetzungen

- Node.js 24 (siehe `engines` in `package.json`)
- PostgreSQL erreichbar über `DATABASE_URL` (für Migrationen/lokalen Start)

### Umgebungsvariablen

| Variable | Pflicht | Bedeutung |
| --- | --- | --- |
| `DATABASE_URL` | ja | Vorhandene PostgreSQL, eigenes Schema `cockpit` |
| `COCKPIT_LESER_URL` | für installierte Module | Zugang der Leserolle in derselben Datenbank (COPI-261, üblich `cockpit_leser`). Nur mit ihr liest das Cockpit die Views von Modulen, die als Paket installiert sind; ohne sie oder ohne Verbindung zeigen diese Module „Dieses Modul ist gerade nicht verfügbar.“ Alle anderen Module brauchen sie nicht. Darf die Rolle Tabellen im Schema `cockpit` lesen (etwa weil hier der Zugang aus `DATABASE_URL` steht), startet das Cockpit nicht und nennt den Grund. War die Rolle beim Start nicht erreichbar, holt das Cockpit diese Prüfung vor dem ersten Lesen nach; bis dahin bleiben die installierten Module nicht verfügbar, der Grund steht im Log. Siehe [Modul-Vertrag](../../modul-vertrag.md), „Welche Rolle die View liest“ |
| `COCKPIT_INSTALLER_URL` | nur im Container des Installers | Zugang der Installer-Rolle in derselben Datenbank (COPI-261, üblich `cockpit_installer`, angelegt mit `installer-sql`). Nie dem Cockpit selbst geben: mit ihr lassen sich Rollen anlegen. **Unter Coolify** nie als Variable des Service, denn die bekommen alle Container, sondern wie `COCKPIT_LIZENZSCHLUESSEL` in der [Datei des Installers](ersteinrichtung.md#coolify-die-datei-des-installers). Die Anwendung liest die Variable nicht, nur der Dienst `cockpit-installer` und die Befehle `installer-sql` (den Namen der Rolle) und `agent-zugang`. Der Dienst braucht dazu `DATABASE_URL` und `COCKPIT_LESER_URL` (nur für den Namen der Leserolle). Siehe [Installer einrichten](ersteinrichtung.md#installer-einrichten-freiwillig) und [Server-Kommando](befehle.md) |
| `COCKPIT_FREMDER_CODE` | nein | Fremde Repos (`besitzer/repo`, durch Komma getrennt), deren Module eigenen Code mitbringen dürfen (COPI-261). Leer: keines. Ein Eintrag heißt volles Vertrauen: Der Code läuft ohne Sandbox im Prozess des Cockpits und könnte dessen Umgebung und Datenbankzugang lesen. In anderer Form starten Cockpit und Installer nicht. Gilt für `cockpit` und `cockpit-installer`. Siehe [Module mit Code](../../modul-manifest.md#module-mit-code) |
| `COCKPIT_MODULVERZEICHNIS` | nein | Der Ordner mit dem Code installierter Module (COPI-261), in den Compose-Vorlagen `/module` im Volume `cockpit-module`: im Cockpit nur lesend, im Installer beschreibbar. Ohne sie lehnt der Installer Module mit Code ab. Mit der Variable startet das Cockpit unter einem Aufseher, ohne sie wie bisher als ein Prozess ohne Modulcode. Siehe [Laden und Aufseher](../../modul-code.md#laden-und-aufseher) |
| `COCKPIT_CODE_AUS` | nein | `ja` startet das Cockpit, ohne Modulcode zu laden; Module und Daten bleiben. Nur der Wert `ja` gilt. Nach drei Abstürzen in fünf Minuten setzt ihn der Aufseher selbst für das Cockpit, bis sich die installierten Module ändern |
| `TEST_DATABASE_URL` | nur für Tests | Datenbank der Datenbank-Tests; der Name muss auf `_test` enden (siehe „Quality Gates"). Die Anwendung liest sie nicht, die Tests lesen dafür **nie** `DATABASE_URL`. |
| `BETTER_AUTH_SECRET` | in Produktion | Geheimnis, mit dem Better Auth Sitzungen signiert und TOTP-Schlüssel verschlüsselt, mind. 32 Zeichen (`openssl rand -base64 32`). Ohne Wert startet das Cockpit in Produktion nicht; in der Entwicklung liegt ein Zufallsgeheimnis in `.cockpit-dev-secret` und bleibt über Neustarts gleich (siehe „Auth-Geheimnis"). |
| `COCKPIT_DOMAIN` | nein | Öffentliche Domain; bestimmt die Basis-URL (`https://…`) |
| `COCKPIT_BETREIBER_INSTANZ` | nein | `ja` markiert die Instanz des Betreibers (COPI-259): Betreuer und Betriebs-Admin sind dieselbe Person, der Hauptbetreuer hat dort alle Rechte, auch `betreuer_zugriff_freigeben` (Verwaltung › Betrieb und Daten › Betreuung), `benutzer_sehen`, `benutzer_bearbeiten` und `rollen_verwalten`. Eine weitere Betreuer-Person hat dort die Rechte wie bei einem Kunden (Entscheidung vom 16.12.2026). Nur der Wert `ja` gilt; in der Oberfläche ist das nicht umschaltbar. Ersetzt den entfallenen Befehl `modul-freigabe`. **Vor dem Umstieg auf 2.0 setzen**, sonst fehlt dort „Betrieb und Daten“ |
| `COCKPIT_PASSKEY_DIREKT` | nein | Anmeldung nur mit Passkey auf `/anmelden` (COPI-268): ohne E-Mail und Passwort, das Gerät prüft PIN oder Biometrie. Standard an; nur der Wert `aus` schaltet sie ab. Braucht die feste Basis-URL (`COCKPIT_DOMAIN`). E-Mail und Passwort mit zweitem Schritt bleiben immer |
| `PORT`, `HOST` | nein | Default `3000` / `0.0.0.0` |
| `SMTP_HOST` | für Einladungen | Vorhandener mailcow-SMTP |
| `SMTP_PORT` | nein | Default `587` (STARTTLS erzwungen); `465` spricht TLS von Anfang an |
| `SMTP_USER`, `SMTP_PASS` | nein | Nur gesetzt, wenn der Server Authentifizierung verlangt |
| `SMTP_FROM` | für Einladungen | Absenderadresse. Ein Anzeigename wird verworfen — Mails gehen ohne ihn raus (Architektur-Vorschlag Abschnitt 7) |
| `COCKPIT_IMAGE_DIGEST` | in Produktion | Digest des laufenden Images (`sha256:…`), derselbe Wert wie in den `image:`-Zeilen (mit Installer auch in seiner); mit Docker Compose steht er einmal in der `.env`. Das Cockpit meldet ihn beim Start nach `cockpit.instanz` (COPI-39); ohne ihn lässt sich ein Update nicht bestätigen. Fehlt er oder ist er kaputt, bleibt er leer, mit Hinweis im Log |
| `COCKPIT_KOORDINATOR_URL`, `COCKPIT_KOORDINATOR_SECRET` | für den Assistenten | Webhook des Koordinator-Agenten in n8n und das gemeinsame Geheimnis der Signatur (mind. 32 Zeichen), beide oder keins (COPI-54). Ohne beide sagt der Chat, dass kein Assistent angebunden ist |
| `COCKPIT_PIPELINE_SECRET` | für die Entwicklungspipeline | Gemeinsames Geheimnis mit dem Runner (mind. 32 Zeichen), HMAC über den Rumpf (COPI-145, [`docs/pipeline-api.md`](../../pipeline-api.md)). Ohne Wert nimmt `/pipeline` nichts an |
| `COCKPIT_PIPELINE_PAUSCHALE_FREIGABE_MIN`, `COCKPIT_PIPELINE_PAUSCHALE_ESKALATION_MIN` | nein | Minuten, die die Kalkulation je Freigabe (Standard 5) und je Eskalation (Standard 15) zum erfassten Aufwand rechnet (COPI-254, [`docs/pipeline-api.md`](../../pipeline-api.md)). Nur ganze Zahlen von 0 bis 240, alles andere ergibt den Standard |
| `COCKPIT_KOORDINATOR_FRIST` | nein | Sekunden, bis eine ausbleibende Antwort im Verlauf steht (Standard 120) |
| `COCKPIT_CHAT_TAGESLIMIT` | nein | Nachrichten an den Assistenten je Konto und Tag (Standard 50, COPI-57) |
| `COCKPIT_CHAT_MAIL_NACH_MINUTEN` | nein | Nach wie vielen Minuten eine dringende, ungelesene Nachricht per E-Mail gemeldet wird (Standard 15, COPI-60) |
| `COCKPIT_VAPID_PUBLIC_KEY`, `COCKPIT_VAPID_PRIVATE_KEY` | für Push | Das Paar aus `vapid-erzeugen` (COPI-59), beide oder keins. Ohne sie gibt es keinen Push, dringende Nachrichten kommen per E-Mail |
| `COCKPIT_VAPID_KONTAKT` | nein | `mailto:` oder `https:` für die Push-Dienste; ohne Angabe die Adresse des Cockpits |
| `COCKPIT_SCHLUESSEL` | nein | Schlüssel für die Geheimnisse der Benachrichtigungskanäle (COPI-259): 32 Byte als base64, `openssl rand -base64 32`. Ohne ihn sind Slack und Telegram nicht wählbar; in falscher Form startet das Cockpit nicht. Siehe [Geheimnisse](geheimnisse.md) |
| `COCKPIT_INSTANZ_NAME` | nein | Name der Instanz, etwa der des Betriebs (COPI-43). Steht wie im Prototyp unter der Wortmarke und mobil über dem Seitentitel; höchstens 40 Zeichen, ohne Angabe keiner |
| `COCKPIT_WARTUNGSFENSTER` | nein | Wann das Cockpit im Modus `automatisch` ein Image-Update beantragt (COPI-235): `di 07-09` (Standard, auch ohne Angabe oder leer) oder `jederzeit` (ohne Fenster, ohne Tagesgrenze; der Schutz je Ziel bleibt). Jeder andere Wert verhindert den Start. Module sind davon unberührt |
| `COCKPIT_VERSION`, `COCKPIT_COMMIT` | nein | Werden **beim Bauen** gesetzt (Build-Argumente), nicht in der Instanz. Ohne sie meldet sich das Cockpit mit der Version aus `package.json` und „lokal" |

Ohne `SMTP_HOST` und `SMTP_FROM` startet das Cockpit, verschickt aber keine
Mail und registriert die Einladungsroute gar nicht erst; beim Start steht ein
entsprechender Hinweis im Log.
