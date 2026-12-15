# Chat

[Zurück zum Handbuch](../README.md)

## Chat (Epic E4, COPI-52 bis COPI-61)

Der Vertrag für den Koordinator-Agenten steht in [`docs/koordinator-api.md`](../../koordinator-api.md) (COPI-61).

Der Chat (ADR 6) hat zwei Kanäle: je Benutzer den eigenen **Assistenten**-Kanal mit dem Koordinator-Agenten und einen
gemeinsamen **Team**-Kanal der Instanz. Threads je Vorgang kommen mit E5 (Entscheidung Stefan, 23.09.2026: E4 vor E5).

- **Seiten** wie „Chat" und „Chat – Desktop" im Prototyp: `GET /chat` (Assistent) und `GET /chat/team`; am Desktop die
  Liste „Verlauf" mit Vorschau und Ungelesenem, mobil eine Umschaltung Assistent/Team im Kopf. `?vor=<id>` blättert zu
  älteren Nachrichten (50 je Seite). Die Zahl ungelesener Nachrichten steht an der Glocke in der Kopfzeile.
- **Nachrichten und Posteingang (COPI-112):** Der Chat ist kein Eintrag der Navigation mehr, man erreicht ihn aus der Glocke. In „Verlauf" stehen unter
  den Kanälen die **Postfächer** — Module mit `posteingang:` (`docs/modul-vertrag.md`), etwa die Nachrichten des Demo-Moduls
  Eingang — unter `/chat/postfach/<kennung>`. Rechts oben auf jeder angemeldeten Seite zeigt ein **Badge** alles
  Ungelesene (Chat, Postfächer, Meldungen auf Gelb/Rot seit dem letzten Besuch der Seite Meldungen) und klappt eine Liste
  mit Titel, Anriss und Link auf; „Alle als gelesen" (`POST /posteingang/gelesen`, Herkunft Pflicht) setzt alles auf
  gelesen. `GET /posteingang` liefert nur das Badge; `pwa.js` holt es jede Minute, solange es zugeklappt ist. Der
  Lesestand steht in `posteingang_stand` und `modul_gelesen` (Migration 0036), nie in einer Fachtabelle.
- **Schreiben** per Formular, ohne Skript: `POST /chat`, `POST /chat/team`; gespeichert, dann `303` zurück. Herkunft
  Pflicht (`herkunftBelegt`, sonst `403`), leer oder über 4000 Zeichen ergibt `400` mit Hinweis, die Eingabe bleibt im
  Feld. **Enter schickt ab**, Strg+Enter (oder Umschalt+Enter) macht eine neue Zeile — nicht während einer IME-Eingabe,
  nicht bei leerem Feld; auf Touch-Geräten bleibt Enter eine neue Zeile (COPI-64). Ohne Skript sendet der Knopf.
- **Koordinator (COPI-54):** Eine Nachricht im Assistenten-Kanal geht nach dem Speichern signiert an den n8n-Webhook
  (HMAC-SHA256 über `<zeitpunkt>.<rumpf>`, Kopfzeilen `x-cockpit-zeitpunkt` und `x-cockpit-signatur`); das Cockpit
  wartet höchstens 5 Sekunden auf die Quittung, nie auf den Agentenlauf. Scheitert sie, steht eine Meldung des Cockpits
  im Verlauf. Solange die letzte Frage unbeantwortet ist, steht „arbeitet an einer Antwort …" darunter, nach der Frist
  „antwortet gerade nicht" — berechnet beim Anzeigen, ohne Scheduler. Der Team-Kanal geht nicht an den Koordinator.
  Ohne konfigurierten Webhook nimmt der Assistenten-Kanal nichts an (`409`).
- **Antwortweg (COPI-55):** Der Koordinator antwortet über die Agenten-API, `POST /intern/chat/antwort` (Recht
  `chat_antworten`), je Frage genau einmal; den Zustand liest er über `GET /intern/zustand` (Recht `zustand_lesen`) —
  genau die Kundensicht der Übersicht, nie ein Rohbefund. Jede gespeicherte Nachricht geht an den Verteiler im Prozess
  (`src/chat/ereignisse.ts`), an dem SSE (COPI-56) und Push (COPI-59) hängen.
- **Ohne Neuladen (COPI-56):** `GET /chat/ereignisse` und `GET /chat/team/ereignisse` sind Server-Sent Events des
  Kanals; jede neue Nachricht kommt als fertig escaptes HTML-Fragment (dasselbe Partial wie die Seite) mit ihrer ID.
  Beim Wiederverbinden liefert `Last-Event-ID` (beim ersten Öffnen `?seit=`) das Verpasste nach, in Reihenfolge und ohne
  Doppelte; mehr als eine Seite verpasst heißt „neu laden". Heartbeat alle 25 s, höchstens fünf Streams je Konto
  (`429`). `/chat/skript.js` hängt die Nachrichten an; ohne Skript bleibt die Seite, wie sie ist. Caddy reicht
  `text/event-stream` von selbst sofort durch (geprüft mit `caddy reverse-proxy`, Ereignis nach 0,06 s).
- **Tageslimit (COPI-57, ADR 1):** Nachrichten an den Assistenten zählen je Konto und Berliner Kalendertag
  (`COCKPIT_CHAT_TAGESLIMIT`, Standard 50), atomar in `cockpit.chat_verbrauch` — auch parallele Anfragen kommen nicht
  darüber. Am Limit wird nichts gespeichert und nichts weitergeleitet (`429`, die Eingabe bleibt im Feld), die Seite
  nennt den Zeitpunkt, ab dem es wieder geht (Mitternacht, sommerzeitfest); ab 80 % zeigt sie den Rest. Der Team-Kanal
  zählt nicht. Die Budget-Wache liest den Verbrauch über `GET /intern/chat/verbrauch` — Summen je Tag, keine Kennungen.
- **E-Mail-Zweitkanal (COPI-60, ADR 6):** Eine dringende Nachricht im Assistenten-Kanal, die sein Besitzer nach der
  Frist (`COCKPIT_CHAT_MAIL_NACH_MINUTEN`, Standard 15) nicht gelesen hat, meldet das Cockpit per E-Mail — Pflicht,
  nicht Fallback, auch neben Push. Die Mail nennt nur Anzahl und Link auf `/chat`, **nie den Inhalt**; höchstens eine
  je Konto und Stunde, sie fasst alles Fällige zusammen. Vermerk (`cockpit.chat_mail`), Protokoll
  (`chat_mail_gesendet`, nur die Anzahl) und Versand laufen in einer Transaktion: scheitert SMTP, versucht es der
  nächste Lauf (jede Minute) wieder, und auch nach einem Neustart geht keine Nachricht doppelt. Ohne SMTP gibt es den
  Zweitkanal nicht; der Start weist darauf hin. Die Auswahl ist eine reine Funktion (`faelligeMails` in
  `src/chat/zweitkanal.ts`).
- **Wer:** Recht `chat_nutzen` (jede Rolle; der Betreuer sieht damit auch den Team-Kanal). Ohne das Recht die neutrale
  404. Den Assistenten-Kanal sieht nur sein Besitzer.
- **Inhalte bleiben Text:** escaped, nie verlinkt, kein Markdown (ADR 10, Regel wie JAC-577). Antworten des Koordinators
  tragen „KI", der Assistenten-Kanal die Marke „KI-gestützt" (Art. 50 KI-VO). Als gelöscht markierte Nachrichten
  erscheinen als „Nachricht gelöscht", ohne Inhalt.
- **Lesestand:** wer die jüngste Seite eines Kanals ansieht, hat ihn gelesen; Blättern ändert daran nichts.
- **Häkchen und Trenner „Neu" (COPI-69), nur im Assistenten-Kanal:** Eigene Nachrichten tragen in der Meta-Zeile einen
  Haken (**gesendet**: gespeichert, keine Quittung), zwei Haken (**angenommen**: der Webhook des Koordinators hat
  quittiert; die Route setzt `cockpit.nachricht.zugestellt_am`, Migration 0031, einmalig und danach unveränderlich) oder
  zwei Haken in Akzentfarbe (**beantwortet**: im Verlauf steht nach der Nachricht eine Antwort des Koordinators; abgeleitet,
  keine Spalte — Meldungen des Cockpits zählen nicht). Scheitert die Weiterleitung, bleibt es beim Haken, dazu der
  bestehende Hinweis im Verlauf. Das Symbol ist dekorativ, ein Text nur für Screenreader nennt den Stand. Trifft per SSE
  eine Antwort ein, springen die eigenen Nachrichten davor ohne Neuladen auf „beantwortet"; „angenommen" steht schon beim
  Neuladen nach dem Absenden, weil die Quittung vor der Weiterleitung (303) gespeichert wird. Vor der ersten ungelesenen
  fremden Nachricht steht der Trenner „Neu" (`role="separator"`): dafür liest die Seite den alten Lesestand, bevor sie ihn
  neu setzt; beim Blättern nur, wenn diese Nachricht auf der Seite liegt. Der Team-Kanal bleibt ohne beides.
