# Schema und Migrationen

[Zurück zum Handbuch](../README.md)

Auf einer neuen Kundeninstanz entsteht das Schema `cockpit`, und bei einem Image-Update wird es
nachgezogen, **ohne dass jemand von Hand SQL ausführt**. Der Weg ist ein Befehl des
[Server-Kommandos](befehle.md):

```bash
# Neue Instanz: einmal vor dem ersten Start. Update: nach jedem Wechsel des Images.
# Nur mit Installer, vor dem Wechsel: anhalten, damit keine Installation in das Update läuft.
docker compose stop cockpit-installer
docker compose run --rm cockpit node dist/cli/index.js migrieren
docker compose up -d cockpit
# Nur mit Installer, nach jedem Wechsel des Images: er braucht dasselbe wie das Cockpit.
docker compose pull cockpit-installer && docker compose up -d cockpit-installer
```

`run --rm`, nicht `exec`: das Cockpit **startet ohne Schema nicht**, und in einem beendeten Container
lässt sich nichts ausführen. `run` startet einen einmaligen Container mit derselben Umgebung
(`DATABASE_URL` …) und räumt ihn danach weg. Ist die Datenbank auf dem Stand, tut `migrieren` nichts
(„Das Schema ist auf dem Stand: nichts zu tun.") — der Befehl ist beliebig oft wiederholbar.

| Aufruf | Wirkung |
| --- | --- |
| `migrieren` | wendet alle ausstehenden Migrationen an, in der Reihenfolge ihrer Nummern |
| `migrieren --status` | zeigt je Migration `angewendet`, `ausstehend` oder `unbekannt`, ändert nichts |
| `migrieren --zurueck --bestaetigt` | nimmt **nur die letzte** Migration zurück (siehe [Rückwärts](#rückwärts-wann-von-wem-womit)) |

**Was das Image dafür enthält.** Der Runner (`src/datenbank/migrationen.ts`, im Build als
`dist/datenbank`) und die Migrationen (`db/migrations`, im Image `/app/db/migrations`). Es gibt **eine** Implementierung: `npm run migrate`
(Entwicklung, Testdatenbank, CI) ruft dieselbe Bibliothek.

**Die Start-Prüfung.** Als Erstes, vor jeder anderen Abfrage, vergleicht das Cockpit die Datenbank mit
den Migrationen des Images. Fehlt das Schema oder eine Migration, endet es mit **Exit-Code 3** und sagt,
was fehlt und was zu tun ist — statt mit einem SQL-Fehler:

```
COCKPIT STARTET NICHT
Das Schema cockpit fehlt in der Datenbank. Migration 0001_init ausstehend (und 15 weitere).
Bitte ausführen: docker compose run --rm cockpit node dist/cli/index.js migrieren
```

Mit `restart: unless-stopped` (Compose-Fragment) startet der Container in diesem Zustand immer wieder
neu und wiederholt die Meldung, bis migriert ist: das ist gewollt, es macht den fehlenden Schritt
sichtbar. Ist die Datenbank **neuer als das Image** (angewendete Migration, die das Image nicht kennt),
startet das Cockpit mit einer Warnung im Log: ein Rückbau auf ein älteres Image soll nicht am Schema
scheitern, additive Migrationen tragen das.

**Warum nicht automatisch beim Start?** Ein Image-Update würde die Datenbank sonst ohne Freigabe
verändern. Das widerspricht „Updates sind Anträge" ([ADR 0002](../../adr/0002-freigabe-direkt.md)). Freigegeben wird
im Modus `rueckfrage` außerhalb des Cockpits, in `direkt` und `automatisch` ([ADR 0003](../../adr/0003-update-automatisch.md)) im
Cockpit selbst. Die Ausführung liegt immer außerhalb, beim Werkzeug `cockpit-update` bzw. beim Betreuer, und der Schritt `migrieren` ist dabei
sichtbar und protokollierbar. Auch ein getrennter Init-Container wurde verworfen: er brauchte einen
zweiten Dienst je Kunde („ein Prozess, ein Container").

**Regeln des Runners.**

- **Nur ein Lauf zugleich.** `LOCK TABLE cockpit.migration_sperre` in einer offenen Transaktion auf einer zweiten
  Verbindung umschließt jeden Lauf: rufen Betreuer und Admin-Agent gleichzeitig `migrieren` auf, wartet der zweite und
  findet danach ein fertiges Schema vor. Die leere Tabelle legt `migrieren` selbst an; außer dem Eigentümer hat keine Rolle
  ein Recht an ihr, eine Rolle eines Moduls kann Migrationen also nicht aufhalten. Stirbt die zweite Verbindung, bricht der
  Lauf ab, ohne die laufende Migration festzuschreiben.
- **Jede Migration in einer eigenen Transaktion**, samt dem Eintrag in `cockpit.schema_migrations`. Eine
  kaputte Migration hinterlässt nichts Halbes; die vorherigen bleiben angewendet, der Fehler nennt die
  Migration (`Migration 0007_… fehlgeschlagen: …`, Exit 1), und der nächste Aufruf setzt dort fort.
- **Nur gültige Paare.** Jede Migration braucht `NNNN_name.up.sql` und `NNNN_name.down.sql`, der Name
  in Kleinbuchstaben. Eine Migration ohne `down` wird abgewiesen: ohne `down` gäbe es keinen Rückweg.

## Rückwärts: wann, von wem, womit

`migrieren --zurueck --bestaetigt` nimmt **genau die letzte** Migration zurück, die das Image kennt
(mehrfach aufrufen für mehr). Es ist die Ausnahme, nicht der Weg, und deshalb bewusst unbequem:

- **Wann:** Nur wenn ein Update zurückgenommen werden muss **und** das Zurückgehen der Daten hinnehmbar ist.
  Die `.down.sql` **löschen Tabellen, Spalten und Daten** (etwa die Passkeys und Ersatzcodes bei `0012`,
  die offenen Wiederherstellungs-Links bei `0014`, bei `0001` das ganze Schema). Meist ist es besser, ein
  älteres Image auf der neueren Datenbank laufen zu lassen (siehe oben); die meisten Migrationen sind
  additiv.
- **Von wem:** Vom Betreuer am Server (später vom Admin-Agenten über `cockpit-update`), **nie**
  automatisch und nie über die Oberfläche. Ohne `--bestaetigt` läuft der Befehl nicht (Exit 2), damit
  ihn kein Tippfehler auslöst.
- **Womit, in dieser Reihenfolge:** (1) Cockpit anhalten (`docker compose stop cockpit`), (2) von Hand eine
  [Sicherung der Datenbank](sicherung.md#sichern) ziehen, (3) `docker compose run --rm cockpit node dist/cli/index.js migrieren
  --zurueck --bestaetigt`, so oft wie nötig, (4) das **ältere** Image eintragen und starten. Ein Image, das
  weniger Migrationen kennt, startet auf der zurückgenommenen Datenbank; eines, das mehr kennt, verweigert
  den Start mit der Meldung oben.

Nicht Teil von `migrieren`: automatisches Zurückrollen bei fehlgeschlagenem Update und die Sicherung
vor der Migration.

Welche Tabellen das Zustandsbild hat und welche Regeln die Datenbank durchsetzt, steht im Handbuch für Entwickler unter
[Zustandsbild](../entwickler/technik/zustandsbild.md).
