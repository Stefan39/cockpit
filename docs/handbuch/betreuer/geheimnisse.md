# Geheimnisse

[Zurück zum Handbuch](../README.md)

### Auth-Geheimnis (COPI-32)

`BETTER_AUTH_SECRET` ist das Geheimnis, mit dem Better Auth **Sitzungs-Cookies signiert** und den **TOTP-Schlüssel
samt dessen Ersatzcodes verschlüsselt**. Ändert es sich, geschieht Folgendes:

| Was | hängt am Geheimnis? | Folge bei einem anderen Geheimnis |
| --- | --- | --- |
| Sitzungen (Cookie-Signatur) | ja | alle abgemeldet, neu anmelden genügt |
| TOTP-Schlüssel und Ersatzcodes eines TOTP-Kontos | ja | Codes werden abgelehnt (der Schlüssel lässt sich nicht mehr entschlüsseln); nur `entsperren` hilft |
| Passkey (öffentlicher Schlüssel, Challenge) | nein | unverändert anmeldbar |
| Ersatzcodes eines Passkey-Kontos (eigene Tabelle, Argon2id) | nein | unverändert gültig |
| Passwort (Argon2id-Hash) | nein | unverändert |

Woher das Geheimnis kommt:

1. **`BETTER_AUTH_SECRET` gewinnt immer.**
2. **Produktion:** Pflicht, ohne startet das Cockpit nicht. Die Datei der Entwicklung wird dort nie gelesen oder angelegt.
3. **Tests:** ein Zufallswert je Aufruf; jeder Test setzt sein Geheimnis selbst.
4. **Entwicklung ohne Variable:** `.cockpit-dev-secret` in der Wurzel des Repos (gitignoriert und in `.dockerignore`, Rechte
   `0600`). Der erste Start legt sie mit 32 Zufallsbytes an und schreibt einen Hinweis in den Log, jeder weitere Start liest
   sie. Vor COPI-32 wurde bei **jedem** Start neu gewürfelt: nach einem Neustart (mit `tsx watch` nach jeder Dateiänderung)
   war ein TOTP-Konto der Entwicklungs-Datenbank unbrauchbar. Angelegt wird die Datei atomar (Zwischendatei, dann harter
   Link), gleichzeitig startende Prozesse teilen sich also dasselbe Geheimnis. Eine zu kurze oder leere Datei bricht den
   Start mit einer Anleitung ab, statt still ein neues Geheimnis zu würfeln. Lässt sich die Datei nicht anlegen (Ordner
   nicht beschreibbar), gilt ein Zufallswert für diesen Prozess, und der Log sagt, was das kostet.

**Woran man ein falsches Geheimnis erkennt:** Die Anmeldeseite sagt in jedem Fall nur „Der Code stimmt nicht." (nichts
verraten). Der Log der Anwendung unterscheidet: bei einem falschen Code steht `Anmeldung: Codeschritt abgelehnt` mit dem
`grund` der Ablehnung, bei einer gescheiterten Prüfung (typisch `"grund":"invalid tag"`) zusätzlich ein `hinweis`, der auf
`BETTER_AUTH_SECRET` verweist. Weder Code noch Schlüssel noch Geheimnis stehen im Log.

**Wiederherstellen:** Ein TOTP-Konto, dessen Geheimnis verloren oder gewechselt ist, öffnet nur noch das Server-Kommando
`entsperren` (siehe „Zweiter Faktor verloren"): Es entfernt die Faktoren, macht das Passwort ungültig und gibt einen Link
aus, über den Passwort und zweiter Faktor neu eingerichtet werden. Ein Passkey-Konto braucht das nicht. Wer in der
Entwicklung `.cockpit-dev-secret` löscht oder `BETTER_AUTH_SECRET` neu setzt, wechselt das Geheimnis. Eine Rotation in Produktion
ist nicht vorgesehen; ein Wechsel dort hätte dieselben Folgen für alle TOTP-Konten.

### Schlüssel für Kanal-Geheimnisse (COPI-259)

`COCKPIT_SCHLUESSEL` ist der Schlüssel, mit dem das Cockpit die Geheimnisse der Benachrichtigungskanäle (Slack-Webhook, Telegram-Token) in der Datenbank
verschlüsselt (AES-256-GCM, `src/geheimnisse/tresor.ts`). Er ist **32 Zufallsbyte als base64**:

```sh
openssl rand -base64 32
```

| Zustand | Folge |
| --- | --- |
| nicht gesetzt | kein Tresor: Slack und Telegram sind unter „Kanäle“ ausgegraut; vorhandene Kanäle schlagen mit `kein-schluessel` fehl, Mail-Kanäle gehen |
| in falscher Form (kein base64, nicht 32 Byte) | das Cockpit **startet nicht** und sagt auf stderr, was erwartet wird; der Wert steht nie in der Meldung |
| gesetzt | Geheimnisse werden beim Anlegen verschlüsselt (frischer IV je Geheimnis, erstes Byte = Version 1) und nur für den Versand entschlüsselt |

Das Geheimnis eines Kanals steht nie in einem Log, nie im HTML (das Feld bleibt leer, die Liste sagt „hinterlegt“) und nie in `letzter_fehler`. Beim Telegram-Token, das in der
Adresse des Aufrufs steht, wird jede Fehlermeldung des Transports verworfen. **Der Schlüssel gehört wie das Auth-Geheimnis in die Konfiguration der Instanz, nicht ins Repo.**
Ein anderer Schlüssel als beim Anlegen macht die vorhandenen Geheimnisse unlesbar (Zustellung `kein-schluessel`); dann legen Sie die Kanäle neu an. Eine Rotation ist nicht
vorgesehen.
