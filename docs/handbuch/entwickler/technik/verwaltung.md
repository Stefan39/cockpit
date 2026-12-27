# Verwaltung, Navigation, Dashboards und Kanäle: Umsetzung

[Zurück zum Handbuch](../../README.md)

## Seiten, Adressen und Rechte

| Seite | Adresse | Recht |
| --- | --- | --- |
| Verwaltung | `/verwaltung` | mindestens ein Recht eines der Einträge |
| Erscheinungsbild | `/verwaltung/system/erscheinungsbild` | `erscheinungsbild_aendern` |
| Navigation | `/verwaltung/system/navigation` | `erscheinungsbild_aendern` |
| Dashboards | `/verwaltung/system/dashboards` | `erscheinungsbild_aendern` |
| Kanäle | `/verwaltung/system/kanaele` | `erscheinungsbild_aendern` |
| Rollen | `/verwaltung/system/rollen` | `rollen_verwalten` |
| Module | `/verwaltung/system/module` | `module_installieren` |
| Updates | `/verwaltung/system/updates` | je Reiter, siehe [Updates](updates.md) |
| Benutzer | `/benutzer` | `benutzer_sehen` |
| Einladen | `/einladung` | wer eine Rolle vergeben darf, siehe [Rollen](rollen.md) |
| Betreuung | `/verwaltung/betrieb/betreuung` | `betreuer_zugriff_freigeben` |

Ohne das Recht antwortet jede Seite mit der neutralen 404. Die Seiten der Betreuung und die alten Adressen stehen unter
[Verwaltung → System und Betrieb](../../betreuer/verwaltung-system.md).

## Erscheinungsbild

Jede Änderung am Standard der Instanz (Hell und Dunkel) ist eine neue Zeile mit dem Namen des Kontos, die jüngste gilt. Die
Anmeldeseite kennt kein Konto und folgt dem Cookie des Browsers, sonst dem Gerät. SVG nimmt das App-Symbol nicht an.

## Navigation

- Jede Änderung hängt eine Zeile an; frühere Stände und wer sie gesetzt hat, bleiben erhalten. Eine Einstellung zu einer Gruppe oder
  einem Modul, die es nicht mehr gibt, bleibt wirkungslos.
- Hat noch keine Gruppe eine eigene Reihenfolge, gilt die gezeigte. Der erste Klick auf „Nach oben“ oder „Nach unten“ legt sie für
  alle Gruppen fest, damit sich nur die beiden vertauschten ändern.
- Die Kennung einer neuen Gruppe besteht aus Kleinbuchstaben, Ziffern und Bindestrichen, höchstens 63 Zeichen, nicht mit einem
  Bindestrich am Anfang.
- Die Seite nennt alle Module mit Namen und Kennung, auch Fachmodule ohne Freigabe für den Betreuer, aber keine Daten.

## Dashboards der Rollen

- „Anlegen“ kopiert den Kern-Standard der Rolle (`src/dashboard/kern-standard.ts`); je Rolle gibt es höchstens ein Dashboard. Es hat
  zunächst das alte Aussehen (3 Spalten, Höhe nach Inhalt); das 12-Spalten-Raster gilt nach dem ersten „Fertig“ oder einer über die
  Felder gespeicherten Anordnung.

| Rolle | Kern-Standard |
| --- | --- |
| Betreuer | Offene Freigaben, Zustand, KI-Verbrauch, Agenten-Status, Letzte Meldungen, dazu die Übersichten der Betriebsmodule |
| Betriebs-Admin | Letzte Meldungen, Agenten-Status, die Übersichten der Module, die die Rolle sieht |
| Mitarbeiter | Letzte Meldungen, die Übersichten der Module, die die Rolle sieht |

- Der Katalog zeigt nur Widgets, die die Rolle sehen darf. Beim Anzeigen prüft das Cockpit jedes Widget noch einmal gegen das Konto;
  fehlt Modul oder Recht, fällt es still weg.
- Ein Widget mit Modulrecht steht im Katalog, wenn die Rolle das Recht ohne eigene Rolle hat (Betriebs-Admin immer, Betreuer in
  Betriebsmodulen und bei „Lesen und entscheiden“, Mitarbeiter nie). Konten mit einer passenden eigenen Rolle können es auf ihrem
  eigenen Dashboard nutzen.
- Entfernen fragt vorher zurück (`GET …/entfernen`), markiert nur, gelöscht wird nichts. Rollen-Dashboards lassen sich nicht teilen.
- Widgets können Einstellungen deklarieren; bisher tut das keines, das Formular fehlt deshalb noch.

## Kanäle und Regeln

- „Entfernen“ führt auf eine Rückfrage. Den Satz zum Geheimnis zeigt sie nur, wenn eines hinterlegt ist. Das Geheimnis bleibt
  verschlüsselt in der markierten Zeile, verwendet wird es nicht mehr.
- Ereignisse von Modulen heißen in den Regeln, unter „Meldungen an Sie“, in Kanälen, Mails und Push „<Modulname>: <Ereignis>“, außer
  der Name nennt das Modul schon (`ereignisAnzeigeName` in `src/module/manifest/registry.ts`).
- Slack und Telegram brauchen `COCKPIT_SCHLUESSEL` ([Geheimnisse](../../betreuer/geheimnisse.md)), Mail braucht `SMTP_HOST` und
  `SMTP_FROM`. Das Geheimnis eines Kanals ist verschlüsselt gespeichert, steht in keinem Log und kommt nie in eine Seite zurück.
- Ein Test zeigt bei einem Fehler nur einen kurzen Code, etwa `slack-404`, `telegram-401` oder `zeitlimit` (10 Sekunden), nie den Text
  der Antwort.
- **Zustellung** (`src/ereignisse/zustellung.ts`): höchstens drei Versuche, nach 1 und nach 5 Minuten. Fehler, die ein neuer Versuch
  nicht heilt, enden sofort; ein entfernter Kanal beendet offene Zustellungen mit `kanal-geloescht`. Ein ausfallender Kanal hält die
  anderen nicht auf, das Ereignis selbst ist gespeichert.
- Eine Nachricht nennt das Ereignis, einen Satz nach Schwere und einen Link, nie Fachdaten. Bei Ereignissen eines Moduls bekommt der
  Kanal nur den Namen des Ereignisses, nie den Titel, den das Modul mitschickt.
- Entfernen markiert nur; das Protokoll hält Anlegen, Entfernen und jede geänderte Regel fest.
- Die Mail zu einem Sicherheitsereignis an das betroffene Konto ist fest und lässt sich nicht abschalten.
