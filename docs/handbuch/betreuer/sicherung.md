# Sicherung und Wiederherstellung der Datenbank

[Zurück zum Handbuch für Betreuer](README.md)

Diese Schritte gelten vor jedem Update, vor jeder Modul-Installation und vor dem Umstieg auf 2.0. `<postgres-dienst>`,
`<datenbank>` und `postgres` (der Superuser) stehen für die Namen Ihrer Instanz. In Coolify ersetzen Sie
`docker compose exec -T <postgres-dienst>` durch `docker exec -i <postgres-container>`, auf dem Server per SSH; den Namen zeigt
`docker ps`.

**Immer als Superuser, nie als `cockpit`.** Schema und Tabellen eines installierten Moduls gehören seiner Rolle `<schema>_modul`,
und die Rolle `cockpit` darf sie nicht lesen. `pg_dump "$DATABASE_URL"` bricht deshalb mit `permission denied for schema …` ab
und hinterlässt eine leere oder unvollständige Datei.

## Sichern

```bash
docker compose exec -T <postgres-dienst> pg_dumpall -U postgres --roles-only > rollen.sql
docker compose exec -T <postgres-dienst> pg_dump -U postgres --format=custom <datenbank> > cockpit.dump
docker compose exec -T <postgres-dienst> pg_restore --list < cockpit.dump | head
```

- **`rollen.sql`** enthält die Rollen des ganzen Servers mit den Prüfwerten ihrer Passwörter. Rollen stehen in keinem Dump; ohne sie
  lässt sich ein Dump mit installierten Modulen auf einem neuen Server nicht zurückspielen.
- Meldet eine der Zeilen einen Fehler, gibt es keine Sicherung. Dass der Dump vollständig ist, belegt der Exit-Code von `pg_dump` (0);
  die dritte Zeile liest nur sein Inhaltsverzeichnis. Dass er sich zurückspielen lässt, zeigt erst ein Versuch auf einem Testserver.
- Beide Dateien gehören zusammen, sind vertraulich und liegen außerhalb des Servers. Notieren Sie dazu den Digest des laufenden
  Images. Die `.env` sichern Sie getrennt, denn ohne `BETTER_AUTH_SECRET` und `COCKPIT_SCHLUESSEL` sind Teile der Daten wertlos.
- **Unter Coolify auch `/opt/cockpit-installer/installer.env` sichern**, vertraulich wie die `.env`: Die
  [Datei des Installers](ersteinrichtung.md#coolify-die-datei-des-installers) steht weder in Coolify noch im Dump und enthält den
  Zugang des Installers und den Lizenzschlüssel.
- Der Installer darf dabei laufen. Steht gerade eine Installation auf „wird installiert“, warten Sie ihr Ende ab.
- **Die Pakete der Module stecken in der Sicherung.** Der Installer hebt in der Datenbank je Modul mit Code die Archive des aktiven und
  des vorigen Stands auf, wenn der Herausgeber sie unterschrieben hat ([Modulcode](../../modul-code.md#aufgehobene-pakete)). Der Dump
  wächst dadurch um höchstens 10 MB je solchem Modul (zweimal 5 MB); gepackt sind die Archive schon, kleiner werden sie im Dump nicht.

## Zurückspielen

Die Reihenfolge ist: anhalten, Rollen, Datenbank, Image. **Zurück geht die ganze Datenbank**, auch was andere Dienste seit der
Sicherung darin geschrieben haben.

1. **Führt [`cockpit-aktualisieren.sh`](../../installation.md#8-update) die Updates aus, es zuerst abschalten**, sonst startet es mitten im
   Zurückspielen einen Dienst: `sudo mv /etc/cron.d/cockpit-aktualisieren /root/`. Warten Sie, bis auch ein laufender Durchgang zu Ende
   ist: `sudo flock /var/lib/cockpit-aktualisieren/sperre true` kehrt dann zurück.

   Dann alles anhalten, was diese Datenbank benutzt, den Installer zuerst:

   ```bash
   docker compose stop cockpit-installer
   docker compose stop cockpit <weitere dienste, etwa n8n>
   ```

2. **Nur auf einem neuen Server: die Rollen.** Die Meldung `role "postgres" already exists` ist dabei normal. Der Superuser hat
   danach das Passwort des alten Servers.

   ```bash
   docker compose exec -T <postgres-dienst> psql -U postgres < rollen.sql
   ```

   Auf demselben Server sind die Rollen noch da.
3. **Gibt es die Datenbank dort schon, sie beiseitelegen.** Auf demselben Server ist das immer so, und sie bleibt als Rückweg
   erhalten. Auf einem neuen Server legt der PostgreSQL-Container sie oft beim ersten Start leer an (`POSTGRES_DB`); auch dann
   umbenennen, sonst bricht Schritt 4 mit `database "…" already exists` ab. Ob es sie gibt, zeigt `psql -U postgres -l`. Der Befehl
   scheitert, solange noch jemand verbunden ist.

   ```bash
   docker compose exec -T <postgres-dienst> psql -U postgres -d template1 -c 'ALTER DATABASE "<datenbank>" RENAME TO "<datenbank>_vorher"'
   ```

4. **Die Datenbank**, als Superuser. `--create` legt sie unter ihrem alten Namen an und setzt die Rechte des Installers an der
   Datenbank; ohne `--create` fehlen sie.

   ```bash
   docker compose exec -T <postgres-dienst> pg_restore -U postgres --create --exit-on-error -d template1 < cockpit.dump
   ```

5. **Auf einem neuen Server unter Coolify** zuerst `/opt/cockpit-installer/installer.env` wiederherstellen, mit Eigentümer und
   Modus wie bei der [Einrichtung](ersteinrichtung.md#coolify-die-datei-des-installers); ohne sie startet der Installer nicht. Dann
   das Image eintragen, das zur Sicherung gehört (`COCKPIT_IMAGE_DIGEST` in der `.env`, in Coolify an allen Stellen derselbe Digest), dann `cockpit` starten, danach die übrigen
   Dienste und zuletzt `cockpit-installer`.
6. Prüfen: anmelden, ein installiertes Modul öffnen, im Log des Installers `Installer arbeitet` suchen. Erst wenn alles stimmt,
   entfernen Sie `<datenbank>_vorher`.
7. **Das Update-Skript erst jetzt wieder einschalten.** Liegt noch eine Schrittdatei `/var/lib/cockpit-aktualisieren/schritt`, gehört sie zu
   einem Update vor dem Zurückspielen: Der nächste Lauf kann es zurücknehmen und den Digest aus ihrer Zeile `alt=` in die `.env` eintragen.
   Ist das nicht das Image aus Schritt 5, oder läuft schon alles, wie es soll, löschen Sie die Datei. Steht unter Verwaltung → Updates
   wieder ein freigegebener Antrag, führt das Skript ihn nach dem Einschalten aus. Dann:
   `sudo mv /root/cockpit-aktualisieren /etc/cron.d/`.
8. Bei [Modulen mit eigenem Code](ersteinrichtung.md#störung-bei-einem-modul-mit-code) unter Verwaltung → Module nachsehen. Das Volume
   `cockpit-module` gehört nicht zur Sicherung, der Installer füllt es neu: unterschriebene Pakete aus der Datenbank, also auch nach dem
   Ende einer Lizenz oder ohne die Quelle, alle anderen aus ihrer Quelle. Steht dort nach einigen Minuten nicht „Code läuft“, installieren Sie
   das Modul noch einmal.
   - `COCKPIT_PRIVATE_QUELLE` und `COCKPIT_LIZENZSCHLUESSEL` bleiben in der `.env` stehen (unter Coolify der Schlüssel in der
     [Datei des Installers](ersteinrichtung.md#coolify-die-datei-des-installers)), auch nach dem Ende einer Lizenz: Updates,
     Lizenzprüfung und alles, was nicht aufgehoben ist, brauchen sie. Ohne die Adresse lädt das Cockpit auch den aufgehobenen Code
     privater Module nicht; fehlt nur der Schlüssel, startet der Installer nicht.
   - Ein vor Cockpit 2.13 installiertes Modul hat erst nach dem ersten Abgleich mit erreichbarer Quelle ein aufgehobenes Paket. Ist
     bis dahin das Volume leer und die Quelle weg, bleibt es ohne Code.
