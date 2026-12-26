# Verwaltung → System und Betrieb (für Betreuer)

Was der Betreuer unter **Verwaltung** (`/verwaltung`) findet, und wo die früheren Einstellungen geblieben sind. Die Rechte sind wie vorher (Entscheidung E5), mit einer Ausnahme: Die Versionen (Updates) sieht der Mitarbeiter nicht mehr, weil sie zum Bereich System gehören. Die Seiten sind aufgeteilt.

[Zurück zum Handbuch für Betreuer](README.md)

## Seiten und Rechte

| Seite | Adresse | Recht |
| --- | --- | --- |
| Übersicht | `/verwaltung` | mindestens eines von `erscheinungsbild_aendern`, `update_beantragen`, `benutzer_sehen`, `betreuer_zugriff_freigeben`, `betriebs_admins_betreuen`, `rollen_verwalten`, `module_installieren`, `technik_sehen` |
| Erscheinungsbild | `/verwaltung/system/erscheinungsbild` | `erscheinungsbild_aendern` |
| Updates, Reiter System | `/verwaltung/system/updates` | `erscheinungsbild_aendern` oder `update_beantragen`; die Betreuersicht mit Digests und Antrag braucht `technik_sehen` und `update_beantragen` |
| Updates, Reiter Module | `/verwaltung/system/updates/module` | `module_installieren` oder `technik_sehen` |
| Updates, Reiter Agenten | `/verwaltung/system/updates/agenten` | `technik_sehen` |
| Betreuer-Personen | `/verwaltung/system/betreuung` | die Rolle Betreuer (Einladen nur der Hauptbetreuer, siehe [Weitere Betreuer-Personen](betreuung.md)) |
| Betriebs-Admins | `/verwaltung/system/betriebs-admins` | `betriebs_admins_betreuen` (siehe [Betriebs-Admins betreuen](betriebs-admins.md)) |
| Betreuung | `/verwaltung/betrieb/betreuung` | `betreuer_zugriff_freigeben` (der Betriebs-Admin, auf der Betreiber-Instanz der Hauptbetreuer) |
| Mein Konto | `/konto` | jedes angemeldete Konto |

Ohne das Recht antwortet jede Seite mit der neutralen 404; ein Reiter der Updates ohne Recht antwortet mit 403, wenn das Konto einen anderen davon sieht. Die Übersicht zeigt je Bereich nur die Einträge, die das Konto aufrufen darf; ein Link ist keine Zugriffsregel, die Seite prüft selbst.

## Updates

**Verwaltung → Updates** hat die Reiter System, Module und Agenten mit dem Freigabemodus und dem Update-Antrag; Verhalten und Prüfungen stehen in [Updates: Umsetzung](../entwickler/technik/updates.md), die Bedienung in [Updates](updates.md). Die schreibenden Pfade bleiben `POST /einstellungen/update`, `/einstellungen/update/bestaetigen`, `/einstellungen/update/zurueckziehen`, `/einstellungen/modul-update`, `/einstellungen/modul-update/bestaetigen` und `/einstellungen/freigabe`, dazu `POST /verwaltung/system/updates/module/suchen` und `…/module/<kennung>/pruefen`. Weiterleitungen und Fehlerseiten zu Modulen zeigen auf den Reiter Module, die übrigen auf den Reiter System. Der Hinweis „Update verfügbar“ unten in der Seitenleiste verlinkt dorthin.

## Betreuung und Erscheinungsbild

`POST /einstellungen/betreuer-zugriff` kehrt zu `/verwaltung/betrieb/betreuung` zurück, `POST /einstellungen/app-symbol/zuruecksetzen` zu `/verwaltung/system/erscheinungsbild`; das Skript des App-Symbols (`/einstellungen/app-symbol/skript.js`) lädt nach dem Speichern dieselbe Seite.

## Alte Adressen

- `GET /einstellungen` → 303 `/konto`.
- `GET /mehr` → 303 `/verwaltung`; ohne Verwaltungsrecht 303 `/`, weil die Verwaltung dort eine 404 wäre.

Alle neuen Routen stehen in der Tabelle in [Routen: was erreichbar ist](routen.md).
