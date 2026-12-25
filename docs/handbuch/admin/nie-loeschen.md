# Nie löschen, nur markieren

[Zurück zum Handbuch](../README.md)

## Nie löschen, nur markieren (COPI-62)

Entscheidung Stefan, 23.09.2026, wegen möglicher Dokumentationspflichten: **Daten werden nie aus dem Bestand gelöscht,
sondern als gelöscht markiert** — auch wenn ein Konto entfernt wird.

- **Die Datenbank sichert es:** `cockpit.nie_loeschen()` weist jedes `DELETE` an den Nachweistabellen ab (Chat, Konten,
  Einladungen, Adressänderungen, Wiederherstellung, Erststart- und API-Token, Wachen, Befunde, Agenten, Instanz,
  Eingriffe, Archiv der Zugangsmittel, Vermerke des E-Mail-Zweitkanals, Modul-Registry, Betreuer-Zugriff, die Queue der
  Entwicklungspipeline samt Audit und Verbrauch, Einstellungen, Vorlagen und Quellenstand der Module, Meldungen zum Modulcode; Migrationen `0024`,
  `0025`, `0027`, `0028`, `0048`, `0051`, `0083`, `0085`). Eine Nachricht ist nach dem Schreiben unveränderlich, eine Löschmarke endgültig.
- **Konten** (`geloescht_am`, `geloescht_von`, `geloescht_email`): beim Entfernen, beim 72-h-Verfall und beim
  zurückgenommenen Erststart wird der Zugang entwertet und die Adresse durch `geloescht-<id>@geloescht.invalid` ersetzt.
  Keine Anmeldung, Einladung oder Adressprüfung findet das Konto mehr; die Adresse lässt sich neu einladen. Dazu gibt
  ein Sitzungs-Hook einem markierten Konto keine Sitzung, und es hat keine Rolle mehr. Der aktivierte Betreuer lässt
  sich nicht markieren, nur übergeben.
- **Zugangsmittel** (TOTP, Passkeys, Ersatzcodes): Die Tabellen, aus denen die Anmeldung liest, enthalten nur
  benutzbare. Wird eines entfernt, hält `cockpit.zugangsmittel_archiv` fest, welche Art, wessen, seit wann und bis
  wann — **ohne Geheimnis**.
- **Agenten**, die nicht mehr im Inventar stehen, bekommen `entfernt_am`; meldet sich einer wieder, gilt er wieder.
- **Ausgenommen** (Stefan, 23.09.2026) sind technische Kurzzeitdaten ohne Dokumentationswert: Sitzungen, Better Auths
  `verification`, `anmeldevorgang`, `passkey_vorgang`, `anmeldeversuch`. Was dort geschieht, steht im Protokoll.
- **Ausgenommen** (Stefan, 30.09.2026) sind außerdem die Tageswerte des KI-Verbrauchs (`cockpit.verbrauch_tag`,
  COPI-98): abgeleitete Summen, die bei jeder Meldung je Tag verworfen und neu geschrieben werden. Der Nachweis ist
  das Protokoll `cockpit.verbrauch`, und dort wird nie gelöscht.
- **Ausgenommen** (COPI-261) ist die Sperrtabelle der Migrationen (`cockpit.migration_sperre`): Sie hat keinen Trigger,
  weil es `cockpit.nie_loeschen()` erst ab Migration `0025` gibt, die Tabelle aber vor der ersten Migration entsteht. Sie
  ist immer leer, und außer dem Eigentümer hat keine Rolle ein Recht an ihr.
- **Tests** räumen trotzdem ab: die Sperre lässt `DELETE` nur zu, wenn `cockpit.testdaten_loeschen = 'ja'` gesetzt ist
  **und** der Name der Datenbank auf `_test` endet (`test/global-setup.ts` setzt es für die Testdatenbank). Nachweise,
  dass die Sperre greift, laufen über `wieImBetrieb` (`test/hilfen.ts`).
- **`./dev demo`** (COPI-80) räumt beim erneuten Einspielen seine eigenen Zeilen ab (Präfix `demo-` in
  `cockpit.wache`/`cockpit.befund`), aber die Dev-Datenbank heißt nicht `..._test` — der Weg über
  `cockpit.testdaten_loeschen` greift dort nicht. Das Skript setzt statt dessen innerhalb einer Transaktion
  `session_replication_role = replica`, was **jeden** Trigger abschaltet und nur einer Superuser-Verbindung gelingt
  (`postgres` im lokalen Dev-Stack; eine Kundeninstanz verbindet sich nie so). Siehe „Lokal entwickeln und testen".
- **Offen (E7):** markierte Konten behalten Name und Adresse. Löschpflicht (DSGVO Art. 17) gegen Aufbewahrungspflicht
  regelt die Aufbewahrungsfrist — dort ggf. Anonymisieren nach Fristablauf statt Löschen.
