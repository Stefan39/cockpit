# Struktur des Repos

[Zurück zum Handbuch](../README.md)

## Struktur

```
src/{server,module,chat}                       Fachliche Bereiche: Seiten-Rahmen (server/navigation.ts, darstellung.ts: App-Rahmen und Dark Mode, COPI-43), Chat (chat, E4), Modul-Registry (module: Block, Katalogprüfung, Einspielen, E5, COPI-77)
src/status/                                     Zustandsbild: Befund und Herzschlag, Zustand einer Wache, Übersicht, Meldungen, Inventar der Agenten, Selbstmeldung und Versionen, Update-Antrag und Eingriffe samt Erfolgsbeleg (E3, COPI-36 bis 41, 43)
src/intern/                                     Agenten-API: Token, Zugänge, Prüfung und Zähler unter /intern; Befund, Inventar, Eingriffe (E3, COPI-35 bis 41)
src/auth/                                       Better Auth, Erststart, zentrales Tor, Anmeldung/Ratenbegrenzung, Rollen/Einladung (E2); Benutzer sehen und bearbeiten, Adressänderung, signierte Bestätigung (COPI-45 bis 47)
src/cli/                                        Server-Kommando: Erststart-Token, Einladung ohne Mail, Betreuerübergabe, Entsperren (E2), Migrieren (E1)
src/datenbank/                                  Migrations-Runner und Start-Prüfung (im Image, COPI-31)
src/mail/                                       SMTP-Versand und Mailinhalte: Einladung (E2), Adressänderung (COPI-47)
src/assets/                                     Asset-Build (Tailwind, Hash im Namen) und Manifest-Leser (COPI-30)
src/agenten/                                     Agenten-Detailseite und Ereignis-Strom (COPI-113, COPI-114)
src/pipeline/                                    Pipeline-Queue und -API für den Runner, HMAC-Signatur, Einstellungen je Repo (COPI-145)
src/posteingang/                                 Posteingang im Kopf, „Zu tun“ im Dashboard, Push bei Neuem (COPI-112, COPI-116, COPI-122)
src/pwa/                                         Symbole der installierbaren App: gezeichnet, eigenes PNG, Satz mit Hash (COPI-58, COPI-101)
src/verbrauch/                                   KI-Verbrauch: Protokoll, Summen je Ticket und Wechselkurs (COPI-97, COPI-98, COPI-99)
views/                                          Eta-Templates (SSR): layout.eta, partials/, eine Datei je Seite
assets/css/input.css                            Tailwind-Quelle mit allen Theme-Werten (Farben hell/dunkel, Schriften)
assets/gebaut/                                  Ergebnis von `npm run assets` (gitignoriert; im Image gebaut)
assets/js/                                       Browser-Skripte ohne Build: Passkey (E2), Chat, App und Service Worker (E4)
db/migrations/                                  Numerierte .up.sql/.down.sql-Paare
config/cockpit.default.yaml                     Default-Konfiguration, ENV überschreibt
dev                                              `./dev up|down|status|test|coverage|reset` — Dev-Stack lokal steuern (COPI-33)
docker/                                          Dockerfile, compose.dev.yaml, compose.fragment.yaml, Caddyfile.fragment, cockpit-aktualisieren.sh (Updates auf Servern mit Docker Compose)
docs/agenten-api.md                              Der Vertrag der Agenten-API für agent-blueprints (Werkzeuge cockpit-api, cockpit-update; COPI-42)
docs/koordinator-api.md                          Der Vertrag für agent-koordinator: Webhook, Signatur, Antwort, Zustand, Verbrauch (COPI-61)
docs/installation.md                             Der Weg auf eine Kundeninstanz: Image, Datenbank, Start, Prüfungen, Update von Hand, Rückweg (COPI-49)
docs/pipeline-api.md                             Der Vertrag der Job-Queue der Entwicklungspipeline: Runner-API, Intake durch Koordinator, Server-Kommando (COPI-145)
docs/modul-vertrag.md                            Der Vertrag für Fachmodule: der `cockpit:`-Block und die SQL-View mit festen Spalten
.github/scripts/release-version.sh               Entscheidet, ob der Stand auf main ein Release wird (COPI-49)
.github/scripts/release-pr.sh                    Legt den Release-PR an oder aktualisiert ihn, nach jedem Merge auf main (COPI-236)
docs/adr/                                        Kleinere technische Einzelentscheidungen (ADR lebt primär in Confluence), etwa 0001: Digest aus der Umgebung
test/e2-abnahme-datenbank.test.ts, e3-…          Die Abnahmen der Epics als durchgehende Abläufe (COPI-29, COPI-42)
test/chat-ende-zu-ende-datenbank.test.ts         Die Abnahme von E4: Frage → Webhook → Antwort → SSE → Push → Lesestand → Tageslimit (COPI-61)
```
