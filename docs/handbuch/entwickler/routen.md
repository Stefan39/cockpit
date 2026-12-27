# Routen: was erreichbar ist

[Zurück zum Handbuch](../README.md)

## Das Tor und die drei Zustände

Das zentrale Tor (`src/auth/zwei-faktor-tor.ts`) entscheidet vor jedem Handler, und zwar nach
drei Zuständen: **anonym**, **Sitzung ohne aktiven zweiten Faktor**, **Sitzung mit aktivem zweitem
Faktor**. Die Tabelle nennt für jede Route der Anwendung, was in jedem Zustand geschieht.
`erreichbar` heißt: die Anfrage erreicht den Handler; `→` ist die Umleitung (`303`) des Tors;
`404 (neutral)` die eine neutrale Seite („Diese Seite gibt es nicht."), die weder verrät, dass es die
Route gibt, noch, warum sie abweist; `404` die von Fastify für einen Pfad, den es nicht gibt;
`401 (Bearer-Token nötig)` die Agenten-API (siehe [Agenten-API](agenten-api.md)): das Tor lässt `/intern` ohne Sitzung durch,
die Route verlangt ein Token — in jedem der drei Zustände dieselbe Antwort.

Die Tabelle wird **geprüft, nicht nur behauptet**:

- `test/routen-tor-datenbank.test.ts` sammelt über Fastifys `onRoute` **jede Route** ein, die die
  fertige Anwendung kennt, und fragt sie in allen drei Zuständen mit echten Sitzungen an. Ein Haken
  beantwortet die Anfrage mit einer Marke, wenn sie den Handler erreicht, und verhindert, dass er
  läuft: so zeigt sich, was das Tor tut und was die Route.
- **Eine neue Route muss sich einordnen.** Steht sie nicht in `test/routen-kategorien.ts`, wird der
  Test rot; die Person, die sie ergänzt, entscheidet damit, ob sie für Anonyme, für Konten ohne Faktor
  oder nur mit Faktor erreichbar ist. Ebenso ein Eintrag, den es nicht mehr gibt. Die Erwartung dort
  ist unabhängig von der Weiche geschrieben (Literale, nicht `torEntscheidung`).
- `test/routen-readme.test.ts` vergleicht diese Tabelle Zeichen für Zeichen mit der aus den Daten:
  ändert sich das Tor oder eine Route, muss das Handbuch mit.

Zwei Dinge fallen an der Tabelle auf. Die Freigaben sind Präfixe: ein unbekannter Pfad unter
`/anmelden/…` (für Anonyme) oder unter `/erststart`, `/gesund/…`, `/abmelden/…` (in jedem Zustand)
erreicht das Tor als freigegeben und bekommt Fastifys `404`, nicht die Umleitung. Es öffnet sich damit
nichts, aber die Antwort unterscheidet sich von der für einen Pfad ohne Präfix. Und
`/einladung` (das Formular) ist für Anonyme neutral `404` statt einer Umleitung (so gewollt).
HEAD verhält sich wie GET.

<!-- routen:start -->
| Route | anonym | Sitzung ohne zweiten Faktor | Sitzung mit zweitem Faktor |
| --- | --- | --- | --- |
| `GET /gesund` | erreichbar | erreichbar | erreichbar |
| `GET /assets/:datei` | erreichbar | erreichbar | erreichbar |
| `GET /manifest.webmanifest` | erreichbar | erreichbar | erreichbar |
| `GET /sw.js` | erreichbar | erreichbar | erreichbar |
| `GET /icons/:datei` | erreichbar | erreichbar | erreichbar |
| `GET /favicon.ico` | erreichbar | erreichbar | erreichbar |
| `GET /pwa.js` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /dashboard.js` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /dashboard-raster.js` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /gridstack.js` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /gridstack.css` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /push/abo` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /push/abmelden` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /push/geraete/:id/entfernen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /push/test` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /agenten` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /agenten/:schluessel` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /benutzer` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /benutzer/:id` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /benutzer/:id/aendern` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /benutzer/:id/bestaetigen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /benutzer/:id/rollen/vergeben` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /benutzer/:id/rollen/entziehen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /benutzer/einladungen/:nummer/zurueckziehen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /zeitplan` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /module` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /module/:kennung` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /module/:kennung/seiten` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /module/:kennung/:id` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /module/:kennung/:id/uebernehmen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /module/:kennung/:id/zurueckgeben` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /module/:kennung/:id/freigeben` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /module/:kennung/:id/freigabe-zurueckziehen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /module/:kennung/:id/anhang/:anhang` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /module/:kennung/:id/anhang/:anhang` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /module/:kennung/:id/anhang/:anhang/bild` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /module/:kennung/:id/entscheiden` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /module/:kennung/:id/entscheidung-zuruecknehmen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /module/:kennung/:id/beauftragen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /module/:kennung/:id/auftrag-zurueckziehen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /module/:kennung/erfassen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /module/:kennung/erfassen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /module/:kennung/erfassungen/:id/verwerfen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /einstellungen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /konto` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /einstellungen/update` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /einstellungen/update/bestaetigen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /einstellungen/update/zurueckziehen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /einstellungen/modul-update` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /einstellungen/modul-update/bestaetigen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /einstellungen/app-symbol/skript.js` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /einstellungen/app-symbol` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /einstellungen/app-symbol/zuruecksetzen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /einstellungen/betreuer-zugriff` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /einstellungen/freigabe` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/module` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/module/hinzufuegen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/module/hinzufuegen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/module/pruefung/:id` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/module/pruefung/:id/installieren` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/module/pruefung/:id/zurueckziehen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/module/:kennung/einrichten` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/module/:kennung/einrichten` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/module/:kennung/vorlage/:nummer` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/module/:kennung/agent/:agent/token` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/module/:kennung/agent/:agent/token/:id/widerrufen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/erscheinungsbild` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/erscheinungsbild/darstellung` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/updates` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/updates/module` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/updates/agenten` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/updates/module/suchen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/module/lizenz` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/updates/module/:kennung/pruefen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/betrieb/betreuung` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/betreuung` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/betreuung/einladen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/betreuung/personen/:id/sperren` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/betreuung/personen/:id/sperren` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/betreuung/einladungen/:nummer/zurueckziehen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/betrieb/betreuung/personen/:id/sperren` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/betrieb/betreuung/personen/:id/sperren` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/betrieb/betreuung/vertretung/erteilen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/betrieb/betreuung/vertretung/:id/beenden` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/betriebs-admins` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/betriebs-admins/:id/zuruecksetzen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/betriebs-admins/:id/bestaetigen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/betriebs-admins/:id/entfernen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/betriebs-admins/einladungen/:nummer/zurueckziehen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/navigation` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/navigation/gruppe` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/navigation/modul` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/rollen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/rollen/neu` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/rollen/neu` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/rollen/:id` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/rollen/:id` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/rollen/:id/loeschen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/rollen/:id/loeschen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/kanaele` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/kanaele` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/kanaele/testmail` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/kanaele/:id/test` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/kanaele/:id/entfernen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/kanaele/:id/entfernen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/kanaele/regeln` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /konto/wege` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /einrichtung` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /einrichtung/smtp/test` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /einrichtung/:schritt` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /vorschau` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /vorschau/beenden` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /sicherheit` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /sicherheit/bestaetigen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /sicherheit/bestaetigen/code` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /sicherheit/bestaetigen/passkey/optionen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /sicherheit/bestaetigen/passkey` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /sicherheit/skript.js` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /sicherheit/passkey` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /sicherheit/passkey/optionen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /sicherheit/passkey/pruefen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /sicherheit/passkey/:id/entfernen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /sicherheit/passkey/:id/entfernen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /sicherheit/totp/entfernen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /sicherheit/totp/entfernen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /sicherheit/totp` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /sicherheit/totp` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /sicherheit/totp/pruefen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /sicherheit/ersatzcodes` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /sicherheit/ersatzcodes` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /sicherheit/passwort` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /sicherheit/passwort` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /darstellung` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /mehr` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /meldungen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /benachrichtigungen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /chat` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /chat` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /chat/team` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /chat/team` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /chat/ereignisse` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /chat/team/ereignisse` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /chat/skript.js` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /chat/postfach/:kennung` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /posteingang` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /posteingang/gelesen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /widget/:schluessel` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /dashboard/:id` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /dashboard/:id/bearbeiten` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /dashboard` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /dashboard/start` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /dashboard/:id/widget` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /dashboard/:id/widget/:wid` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /dashboard/:id/widget/:wid/platz` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /dashboard/:id/anordnung` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /dashboard/:id/teilen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /dashboard/:id/entfernen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /dashboard/:id/entfernen` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /verwaltung/system/dashboards` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `POST /verwaltung/system/dashboards` | → `/anmelden` | → `/zwei-faktor` | erreichbar |
| `GET /anmelden` | erreichbar | → `/zwei-faktor` | erreichbar |
| `POST /anmelden` | erreichbar | → `/zwei-faktor` | erreichbar |
| `GET /anmelden/code` | erreichbar | → `/zwei-faktor` | erreichbar |
| `POST /anmelden/code` | erreichbar | → `/zwei-faktor` | erreichbar |
| `GET /anmelden/passkey/skript.js` | erreichbar | → `/zwei-faktor` | erreichbar |
| `POST /anmelden/passkey/optionen` | erreichbar | → `/zwei-faktor` | erreichbar |
| `POST /anmelden/passkey/pruefen` | erreichbar | → `/zwei-faktor` | erreichbar |
| `GET /anmelden/passkey-direkt/skript.js` | erreichbar | → `/zwei-faktor` | erreichbar |
| `POST /anmelden/passkey-direkt/optionen` | erreichbar | → `/zwei-faktor` | erreichbar |
| `POST /anmelden/passkey-direkt/pruefen` | erreichbar | → `/zwei-faktor` | erreichbar |
| `POST /abmelden` | erreichbar | erreichbar | erreichbar |
| `GET /erststart/:token` | erreichbar | erreichbar | erreichbar |
| `POST /erststart/:token` | erreichbar | erreichbar | erreichbar |
| `GET /einladung/:token` | erreichbar | → `/zwei-faktor` | erreichbar |
| `POST /einladung/:token` | erreichbar | → `/zwei-faktor` | erreichbar |
| `GET /zugang-wiederherstellen/:token` | erreichbar | → `/zwei-faktor` | erreichbar |
| `POST /zugang-wiederherstellen/:token` | erreichbar | → `/zwei-faktor` | erreichbar |
| `GET /email-bestaetigen/:token` | erreichbar | → `/zwei-faktor` | erreichbar |
| `POST /email-bestaetigen/:token` | erreichbar | → `/zwei-faktor` | erreichbar |
| `GET /einladung` | 404 (neutral) | → `/zwei-faktor` | erreichbar |
| `POST /einladung` | 404 (neutral) | → `/zwei-faktor` | erreichbar |
| `GET /zwei-faktor` | → `/anmelden` | erreichbar | erreichbar |
| `POST /zwei-faktor/einrichten` | → `/anmelden` | erreichbar | erreichbar |
| `POST /zwei-faktor/pruefen` | → `/anmelden` | erreichbar | erreichbar |
| `GET /zwei-faktor/passkey/skript.js` | → `/anmelden` | erreichbar | erreichbar |
| `POST /zwei-faktor/passkey/optionen` | → `/anmelden` | erreichbar | erreichbar |
| `POST /zwei-faktor/passkey/pruefen` | → `/anmelden` | erreichbar | erreichbar |
| `GET /intern/ping` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/befund` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `PUT /intern/agenten` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/eingriffe` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/eingriffe/:id` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/eingriffe/:id/status` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/ereignis` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/chat/antwort` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/chat/agenten` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/agenten/ereignis` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/zustand` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/chat/verbrauch` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/modul/einstellungen` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/vorgaenge/sperre` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/vorgaenge/freigabe` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/vorgaenge/entscheidungen` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/vorgaenge/erfassungen` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/vorgaenge/erfassungen/:id/uebernommen` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/vorgaenge/auftraege` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/vorgaenge/auftraege/:id/angenommen` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/vorgaenge/auftraege/:id/erledigt` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/verbrauch` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/verbrauch/tickets` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/wechselkurs` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/pipeline/jobs` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/pipeline/jobs` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/pipeline/jobs/:id` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/pipeline/freigaben` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/pipeline/jobs/:id/freigabe-erledigt` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/pipeline/aufraeumen` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `GET /intern/pipeline/verbrauch` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/pipeline/aufwand` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /intern/pipeline/merkmal` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| `POST /pipeline/claim` | 401 (Signatur nötig) | 401 (Signatur nötig) | 401 (Signatur nötig) |
| `POST /pipeline/heartbeat` | 401 (Signatur nötig) | 401 (Signatur nötig) | 401 (Signatur nötig) |
| `POST /pipeline/event` | 401 (Signatur nötig) | 401 (Signatur nötig) | 401 (Signatur nötig) |
| `POST /pipeline/complete` | 401 (Signatur nötig) | 401 (Signatur nötig) | 401 (Signatur nötig) |
| `GET`/`POST` `/api/auth/get-session` | 404 (neutral) | erreichbar | erreichbar |
| `GET`/`POST` `/api/auth/sign-out` | 404 (neutral) | erreichbar | erreichbar |
| `GET`/`POST` jeder andere Pfad unter `/api/auth` | 404 (neutral) | 404 (neutral) | 404 (neutral) |
| jeder Pfad, den es nicht gibt | → `/anmelden` | → `/zwei-faktor` | 404 |
| jeder Pfad, den es nicht gibt, unter `/anmelden/…` | 404 | → `/zwei-faktor` | 404 |
| jeder Pfad, den es nicht gibt, unter `/erststart`, `/gesund/…`, `/abmelden/…`, `/assets` | 404 | 404 | 404 |
| jeder Pfad, den es nicht gibt, unter `/intern` | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) | 401 (Bearer-Token nötig) |
| jeder Pfad, den es nicht gibt, unter `/pipeline` | 401 (Signatur nötig) | 401 (Signatur nötig) | 401 (Signatur nötig) |
<!-- routen:ende -->

Hinweis zu den Zeilen `GET /mehr` und `GET /einstellungen`: Die Tabelle wird erzeugt und zeichengenau geprüft, kennt also keine Anmerkungen. `/mehr` ist nur noch eine Weiterleitung (`303`) auf `/verwaltung`, für ein Konto ohne Verwaltungsrecht auf `/`; `/einstellungen` leitet auf `/konto`. Die Rechte der Seiten `/verwaltung…` prüft jeweils der Handler (neutrale 404), die POST-Pfade unter `/einstellungen/…` bleiben.

Hinweis zur Zeile `GET /widget/:schluessel`: Das Tor lässt nur mit zweitem Faktor durch, die Rechte prüft
der Handler. Der Schlüssel (`<modul>.<kennung>`, etwa `kern.meldungen-letzte`) muss im Widget-Katalog des Kontos stehen:
Recht des Widgets, Modul aktiv und sichtbar, ein Fachmodul für den Betreuer nur mit Freigabe des Betriebs-Admins. Mit
`?w=<id>` muss das gespeicherte Widget zu einem Dashboard gehören, das das Konto sieht, und denselben Schlüssel tragen.
Sonst kommt die neutrale 404 ohne Daten. Die Antwort ist nur der Rahmen `partials/widget.eta` (`no-store`). Scheitert das
Lesen, antwortet die Route mit 200 und `data-widget-fehler` und schreibt den Grund als Warnung ins Log, nie eine 500.

## Dashboards: Datenmodell (Migration 0063)

Vier Tabellen im Schema `cockpit`, alle unter `nie_loeschen()`, Fremdschlüssel ohne `CASCADE`/`SET NULL`:

| Tabelle | Inhalt | Änderbar |
| --- | --- | --- |
| `dashboard` | Titel (1–60 Zeichen), genau eines von `besitzer_id` (eigenes) und `rolle` (Dashboard der Rolle); je Rolle höchstens ein aktives | Titel, einmal die Löschmarke |
| `dashboard_teilen` | ein eigenes Dashboard mit einer Rolle geteilt, je Rolle höchstens eine aktive Zeile | einmal die Löschmarke |
| `dashboard_widget` | Schlüssel, Position, Größe (`1x1` … `3x2`), Einstellungen (`jsonb`-Objekt) | Position, Größe, Einstellungen, einmal die Löschmarke |
| `start_dashboard` | die Startwahl eines Kontos, `dashboard_id` NULL heißt „das der Rolle“ | nie, nur anhängen; die jüngste Zeile gilt |

Ein Konto sieht seine eigenen Dashboards, das seiner Rolle und die mit seiner Rolle geteilten. Es startet mit seiner
Wahl, solange es sie noch sieht, sonst mit dem Dashboard seiner Rolle, sonst mit dem Kern-Standard
(`src/dashboard/kern-standard.ts`). Der Kern-Standard hält je Rolle nur Kern-Widgets; die Übersichten der sichtbaren
Bestandsmodule hängt er erst beim Lesen an (Betriebs-Admin und Mitarbeiter). Welche Widgets eines Dashboards erscheinen,
entscheidet immer der Widget-Katalog des Kontos: ein Recht steht nie im Dashboard.

Die Seiten dazu (`src/server/routes/dashboard.ts`): `GET /` und `GET /dashboard/:id` zeigen je sichtbarem
Widget einen Platzhalter, den `/dashboard.js` einzeln über `GET /widget/:schluessel?w=` füllt (Zeitlimit 10 s, bei 404
fällt der Platzhalter weg). Bearbeiten (`GET /dashboard/:id/bearbeiten` und die `POST`-Routen darunter) darf bei einem
eigenen Dashboard nur der Besitzer, bei einem Rollen-Dashboard, wer `erscheinungsbild_aendern` hat; alles andere — fremd,
nur geteilt, gelöscht, keine Zahl — bekommt dieselbe neutrale 404. Ein Schlüssel außerhalb des Katalogs des Zielkreises
gibt 422; ein neues Widget bekommt immer die Standardgröße seines Manifests. `aktion=einstellen` wird angenommen und
ändert nichts, solange kein Widget Einstellungen erklärt. Rollen-Dashboards legt `POST /verwaltung/system/dashboards` als
Kopie des Kern-Standards an.

Anordnen: Ab 1024 Pixeln Breite verschiebt man Widgets mit der Maus am Kopf und ändert ihre Größe an der
rechten unteren Ecke (Gridstack, `/gridstack.js` und `/gridstack.css` aus `node_modules`, `/dashboard-raster.js`).
„Fertig“ sendet `POST /dashboard/:id/anordnung` mit `anordnung` = JSON `[{id,x,y,b,h}]` für alle Widgets der Seite; der
Server prüft Grenzen (12 Spalten, Zeile 1–200, Zeile plus Höhe höchstens 200, Höhe 1–16), Mindestgröße und Überlappung und speichert alles oder nichts
(sonst 422 mit Hinweis). Ohne Maus setzt `POST /dashboard/:id/widget/:wid/platz` (`spalte`, `zeile` ab 1, `breite`,
`hoehe`) ein Widget; ein Dashboard im alten Modus wechselt dabei ganz ins Raster.
