# Struktur des Repos

[Zurück zum Handbuch](../README.md)

```
src/{server,module,chat}                       Fachliche Bereiche: Seiten-Rahmen (server/navigation.ts, darstellung.ts: App-Rahmen, Hell und Dunkel), Chat (chat), Modul-Registry (module: Block, Katalogprüfung, Einspielen)
src/status/                                     Zustandsbild: Befund und Herzschlag, Zustand einer Wache, Übersicht, Meldungen, Inventar der Agenten, Selbstmeldung und Versionen, Update-Antrag und Eingriffe samt Erfolgsbeleg
src/intern/                                     Agenten-API: Token, Zugänge, Prüfung und Zähler unter /intern; Befund, Inventar, Eingriffe
src/auth/                                       Better Auth, Erststart, zentrales Tor, Anmeldung/Ratenbegrenzung, Rollen/Einladung; Benutzer sehen und bearbeiten, Adressänderung, signierte Bestätigung
src/cli/                                        Server-Kommando: Erststart-Token, Einladung ohne Mail, Betreuerübergabe, Entsperren, Migrieren
src/datenbank/                                  Migrations-Runner und Start-Prüfung (im Image)
src/mail/                                       SMTP-Versand und Mailinhalte: Einladung, Adressänderung
src/assets/                                     Asset-Build (Tailwind, Hash im Namen) und Manifest-Leser
src/agenten/                                     Agenten-Detailseite und Ereignis-Strom
src/pipeline/                                    Pipeline-Queue und -API für den Runner, HMAC-Signatur, Einstellungen je Repo
src/posteingang/                                 Posteingang im Kopf, „Zu tun“ im Dashboard, Push bei Neuem
src/pwa/                                         Symbole der installierbaren App: gezeichnet, eigenes PNG, Satz mit Hash
src/verbrauch/                                   KI-Verbrauch: Protokoll, Summen je Ticket und Wechselkurs
views/                                          Eta-Templates (SSR): layout.eta, partials/, eine Datei je Seite
assets/css/input.css                            Tailwind-Quelle mit allen Theme-Werten (Farben hell/dunkel, Schriften)
assets/gebaut/                                  Ergebnis von `npm run assets` (gitignoriert; im Image gebaut)
assets/js/                                       Browser-Skripte ohne Build: Passkey, Chat, App und Service Worker
db/migrations/                                  Numerierte .up.sql/.down.sql-Paare
config/cockpit.default.yaml                     Default-Konfiguration, ENV überschreibt
dev                                              `./dev up|down|status|test|coverage|reset|demo|vorschau` — Dev-Stack lokal steuern
docker/                                          Dockerfile, compose.dev.yaml, compose.fragment.yaml, Caddyfile.fragment, cockpit-aktualisieren.sh (Updates auf Servern mit Docker Compose)
docs/agenten-api.md                              Der Vertrag der Agenten-API für agent-blueprints (Werkzeuge cockpit-api, cockpit-update)
docs/koordinator-api.md                          Der Vertrag für agent-koordinator: Webhook, Signatur, Antwort, Zustand, Verbrauch
docs/installation.md                             Der Weg auf eine Kundeninstanz: Image, Datenbank, Start, Prüfungen, Update von Hand, Rückweg
docs/pipeline-api.md                             Der Vertrag der Job-Queue der Entwicklungspipeline: Runner-API, Intake durch Koordinator, Server-Kommando
docs/modul-vertrag.md                            Der Vertrag für Fachmodule: der `cockpit:`-Block und die SQL-View mit festen Spalten
.github/scripts/release-version.sh               Entscheidet, ob der Stand auf main ein Release wird
.github/scripts/release-pr.sh                    Legt den Release-PR an oder aktualisiert ihn, nach jedem Merge auf main
docs/adr/                                        Kleinere technische Einzelentscheidungen, etwa 0001: Digest aus der Umgebung
test/e2-abnahme-datenbank.test.ts, e3-…          Durchgehende Abläufe: Anmeldung (e2), Zustandsbild und Updates (e3)
test/chat-ende-zu-ende-datenbank.test.ts         Durchgehender Ablauf des Chats: Frage → Webhook → Antwort → SSE → Push → Lesestand → Tageslimit
```
