# Umstieg einer bestehenden Instanz auf 2.0

[Zurück zum Handbuch für Betreuer](README.md)

Eine Instanz vor 2.0 behält ihre Daten und ihre Module. Neu sind die Navigationsgruppen, die Rollen-Dashboards, die Rechte der Betreuung und die Ereignisse mit Kanälen. Die Migrationen legen die Tabellen an; der Befehl `umstellen-2-0` ordnet danach die Navigation und die Dashboards so, wie die Instanz vorher aussah.

## Was der Befehl tut

- Legt die Gruppen „Module“ (offen) und „Weitere Module“ (zu) an.
- Module der Gruppe „Module“, die **nicht** in der Hauptnavigation angeheftet sind, kommen in „Weitere Module“. Angeheftete bleiben in „Module“. Betriebsmodule und alles, was ein Manifest in eine andere Gruppe legt, bleiben, wo sie sind.
- Legt je Grundrolle (Betreuer, Betriebs-Admin, Mitarbeiter) ein Rollen-Dashboard an: der Kern-Standard der Rolle plus `<modul>.uebersicht` der angehefteten Module, die die Rolle sieht. Das Betreuer-Dashboard bekommt ein Fachmodul nur, wenn der Betriebs-Admin es freigegeben hat.
- Handelnder ist der Hauptbetreuer. Gibt es keinen, bricht der Befehl mit Exit-Code 1 ab, auch im Probelauf.
- Schreibt nur dort, wo noch nichts eingestellt ist. Was die Instanz schon eingestellt hat (eine Gruppe, eine Zuordnung, ein Rollen-Dashboard), bleibt unberührt und steht im Probelauf unter „Übersprungen“. Gelöscht wird nie. Ein zweiter Lauf ändert deshalb nichts.
- Eine Zuordnung auf die alte Sammelkennung `erweiterung` (nur bei Instanzen, die die frühere Sammelgruppe umbenannt hatten) wirkt seit 2.0 nicht mehr, weil Erweiterungen jetzt `erweiterung.<kennung>` heißen. Sie bleibt stehen und wird unter „Übersprungen“ genannt; gelöscht wird sie nicht. Wer die Erweiterungen anders einordnen will, tut das unter Verwaltung → System → Navigation.

## Ablauf

1. **Dump.** Vor allem anderen Datenbank und Rollen als Superuser sichern, wie unter [Sicherung und Wiederherstellung](sicherung.md#sichern) beschrieben (nicht mit der `DATABASE_URL` des Cockpits), und beide Dateien außerhalb des Servers ablegen. Das ist der Rückweg (Schritt 6). Das alte Image und seinen Digest notieren.
2. **Umgebung setzen** (in der `.env` der Instanz, siehe [Voraussetzungen und Umgebungsvariablen](konfiguration.md)):
   - `COCKPIT_BETREIBER_INSTANZ=ja` **nur auf der Instanz des Betreibers**. Ohne die Variable verliert der Betreuer dort „Betrieb und Daten“. Auf Kundeninstanzen bleibt sie weg.
   - `COCKPIT_SCHLUESSEL` (32 Byte, base64, `openssl rand -base64 32`) ist optional. Ohne ihn lassen sich Slack und Telegram nicht als Kanal anlegen; Mail-Kanäle gehen trotzdem.
3. **Image 2.0 einspielen, Migrationen laufen lassen.** Über den Einmaldienst, nicht über `exec`, weil das Cockpit ohne das neue Schema nicht startet:

   ```bash
   docker compose pull cockpit
   docker compose run --rm cockpit node dist/cli/index.js migrieren
   docker compose up -d cockpit
   docker compose run --rm cockpit node dist/cli/index.js migrieren --status
   ```

   Den Installer für Module gibt es erst ab 2.8; wer ihn hat, tauscht bei jedem späteren Update auch sein Image
   ([Update](../../installation.md#8-update-solange-es-cockpit-update-noch-nicht-gibt)).

   Bestehende Instanzen gelten durch die Migration als eingerichtet; der Assistent erscheint nicht.
4. **Probelauf, dann ausführen.**

   ```bash
   docker compose exec cockpit node dist/cli/index.js umstellen-2-0
   docker compose exec cockpit node dist/cli/index.js umstellen-2-0 --ausfuehren
   ```

   Der Probelauf zeigt Gruppen, Zuordnungen und je Rolle die Widgets des Dashboards und schreibt nichts. Erst wenn die Ausgabe stimmt, mit `--ausfuehren` wiederholen. Exit-Codes: 0 erledigt, 1 abgebrochen (zum Beispiel kein Hauptbetreuer), 2 falsche Bedienung.
5. **Prüfliste.**
   - Anmelden als Betreuer, der zweite Faktor wird verlangt.
   - Unter Verwaltung → Betrieb und Daten → Betreuung stehen die Personen der Betreuung. Auf der Betreiber-Instanz ist „Betrieb und Daten“ für den Betreuer sichtbar.
   - Verwaltung → System → Kanäle öffnet sich; Slack und Telegram sind nur mit `COCKPIT_SCHLUESSEL` wählbar.
   - Der Ersteinrichtungs-Assistent wird nicht mehr angeboten und die Übersicht zeigt keinen Hinweis „Einrichtung abschließen“.
   - Die Seitennavigation zeigt „Module“ und „Weitere Module“ wie im Probelauf; angeheftete Module stehen oben.
   - Die Übersicht jeder Rolle (Betreuer, Betriebs-Admin, Mitarbeiter, am einfachsten als Betriebs-Admin mit „Ansicht als Rolle“) zeigt das Rollen-Dashboard. Der Betreuer sieht kein Fachmodul ohne Freigabe.
   - Ein erneuter Aufruf von `umstellen-2-0` (Probelauf) listet keine neuen Gruppen, Zuordnungen und Dashboards mehr.
6. **Rückweg.** Eine Rückwärts-Funktion im Code gibt es für den Umstieg nicht. Wer zurück will, stoppt das Cockpit, spielt den **Dump aus Schritt 1** zurück ([Zurückspielen](sicherung.md#zurückspielen)) und startet das **alte Image** (Digest aus Schritt 1). Das alte Image kennt die neuen Tabellen nicht; ein Dump aus der Zeit nach dem Umstieg passt deshalb nicht zum alten Image.
