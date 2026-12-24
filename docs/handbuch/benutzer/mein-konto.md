# Mein Konto

[Zurück zum Handbuch](../README.md)

**Mein Konto** (`/konto`) steht unten in der Seitennavigation und ist für jedes angemeldete Konto da. Es ist der frühere persönliche Teil der Einstellungen (COPI-259): die Seite hat vier Abschnitte.

- **Anmeldung & Sicherheit:** eine Zusammenfassung Ihrer zweiten Faktoren mit dem Weg zu `/sicherheit` (unten).
- **Benachrichtigungen:** ob Push auf diesem Gerät geht, die Geräte mit Benachrichtigungen und der Test-Push (siehe [Installierbare App](app.md)).
- **Meldungen an Sie:** bei welchem Ereignis Sie eine Mail oder einen Push bekommen (unten).
- **Darstellung:** Hell, Dunkel, „Wie Instanz“ oder „Wie System“ (COPI-259). Ihre Wahl gilt für Ihr Konto auf jedem Gerät, auch ohne Cookie. „Wie System“ folgt dem jeweiligen Gerät und geht dem Standard vor, den die Instanz setzt (Verwaltung → Erscheinungsbild); es wird nur angeboten, solange die Instanz keinen festen Standard (Hell oder Dunkel) hat. „Wie Instanz“ nimmt Ihre eigene Wahl zurück: es erscheint, sobald Sie selbst gewählt haben und die Instanz einen Standard setzt. Wählen Sie nichts, gilt dieser Standard.
- **Start-Dashboard:** haben Sie selbst ein Start-Dashboard gewählt, bringt **Zurück zum Standard** Sie wieder zum Dashboard Ihrer Rolle (oder zum Kern-Standard). Die Anmeldeseite kennt Ihr Konto noch nicht und folgt dem Gerät.

Was die Instanz betrifft (Erscheinungsbild, Updates, Betreuer-Zugriff), steht unter [Verwaltung](../admin/verwaltung.md). Die alte Adresse `/einstellungen` leitet hierher.

![Mein Konto im hellen Modus](../bilder/konto-darstellung-hell.png)

![Mein Konto im dunklen Modus](../bilder/konto-darstellung-dunkel.png)

### Meldungen an Sie

![Mein Konto mit Meldungen an Sie](../bilder/benutzer-konto-wege-desktop.png)

Je Ereignis, das Sie im Cockpit sehen dürfen, wählen Sie zwei Wege: **Mail an mich** und **Push**. **Speichern** übernimmt die Auswahl.

- Es erscheint nur, was Sie sehen dürfen: ein Konto ohne das Recht „Technik sehen“ findet „Update verfügbar“ und „Freigabe offen“ hier nicht. „Modul-Update verfügbar“ steht nur da, wenn Sie Module installieren dürfen. Sicherheitsereignisse stehen nur da, wenn sie Ihr eigenes Konto betreffen können.
- **Sicherheitsmails sind fest.** Bei „Neue Anmeldung“ und „Faktor geändert“ steht bei „Mail an mich“ **immer**: diese Mail an Ihr Konto lässt sich nicht abschalten. Push dazu können Sie wählen.
- „Mail an mich“ wirkt nur, wenn die Instanz Mailversand hat; „Push“ nur, wenn Push eingerichtet ist und Sie ein Gerät unter „Benachrichtigungen“ angemeldet haben. Sonst zeigt die Zeile einen Strich.
- Die Nachricht nennt das Ereignis und führt ins Cockpit, ohne Fachdaten. Verlieren Sie das Recht, ein Ereignis zu sehen, kommt auch nichts mehr dazu an. Eine Admin-Vertretung erweitert Ihre Meldungen nicht: sie zählt für die Auswahl nicht mit, es gilt nur, was Ihr eigenes Konto sehen darf.

Welche Ereignisse zusätzlich an Postfächer, Slack oder Telegram gehen, stellt der Betriebs-Admin unter [Kanäle und Regeln](../admin/kanaele.md) ein.

### Zweite Faktoren verwalten (`/sicherheit`)

„Anmeldung & Sicherheit" (COPI-94), erreichbar über den Abschnitt oben auf „Mein Konto“, für
jede Rolle (es ist das eigene Konto): die Passkeys mit Name und Datum, die Authenticator-App, die
Zahl offener Ersatzcodes und die letzten Änderungen aus dem Protokoll. Von dort: einen weiteren
Passkey auf diesem Gerät anlegen (etwa am iPhone neben dem iMac), die App einrichten oder
entfernen, einen Passkey entfernen, zehn neue Ersatzcodes erzeugen.

- **Frische Bestätigung vor jeder Änderung**, durch einen Faktor, den das Konto schon hat: Passkey,
  Code der App oder Ersatzcode — **nie das Passwort allein**. Ein signiertes Cookie
  (`__Host-faktor-bestaetigt`, HMAC über Sitzung, Konto und Faktor, `SameSite=Strict`) gilt zehn
  Minuten und nur für diese Sitzung (`src/auth/faktor-bestaetigung.ts`). Seiten ohne Bestätigung
  führen zu `/sicherheit/bestaetigen` und danach zurück; Formulare ohne sie ändern nichts.
- **Fehlversuche** zählen auf `code-konto`, dasselbe Budget wie der Codeschritt der Anmeldung (Better
  Auth begrenzt die TOTP-Prüfung mit Sitzung nicht). Jedes Formular verlangt die eigene Herkunft.
- **Am iPhone mit einem iMac-Passkey:** dort mit Passwort und Ersatzcode anmelden, mit einem
  weiteren Ersatzcode bestätigen, Passkey anlegen. Ein Passkey vom Mac lässt sich am Telefon nicht
  per QR-Code verwenden (das geht nur vom Telefon aus); ein synchronisierter (iCloud-Schlüsselbund)
  steht dort ohnehin bereit.
- **Nie der letzte Faktor:** Passkeys und eine geprüfte App zählen, Ersatzcodes nicht. Gezählt und
  entfernt wird in einer Transaktion nach einer Sperre auf das Konto (`src/auth/faktoren.ts`).
- **Nie löschen:** Passkey und App gehen über den Trigger aus `0025` ohne Geheimnis ins
  `zugangsmittel_archiv`, wer entfernt hat, steht im Protokoll. Ersatzcodes werden entwertet
  (`entwertet_am`, Migration `0042`), nicht gelöscht.
- **Ersatzcodes in einer Tabelle:** „Neu erzeugen" entwertet alle bisherigen, auch die der App
  (Better Auth; nur-serverseitiger Endpunkt `src/auth/app-ersatzcodes.ts`). Beim Einrichten der App
  neben einem Passkey entstehen keine sichtbaren neuen Codes; die bisherigen gelten weiter.
- **Protokoll:** `faktor_bestaetigt`, `zweiter_faktor_hinzugefuegt`, `zweiter_faktor_entfernt`,
  `ersatzcodes_erneuert` (jeweils mit `faktor`, nie der Gerätename). **Hinweis-Mail** an die eigene
  Adresse nach jeder Änderung, ohne Link und ohne Code.
- **Passwort ändern (`/sicherheit/passwort`, COPI-269):** nach derselben frischen Bestätigung durch
  einen Faktor, **nicht** durch das bisherige Passwort — so lässt sich auch ein vergessenes Passwort
  ersetzen, solange man noch irgendwo angemeldet ist. Regeln wie bei Einladung und Wiederherstellung
  (12 bis 1024 Zeichen, zweimal eingeben). Danach sind alle **anderen** Sitzungen beendet, die
  eigene bleibt. Protokoll `passwort_geaendert` (mit `anzahl` der beendeten Sitzungen), Hinweis-Mail
  an die eigene Adresse. Wer nirgends mehr angemeldet ist, braucht weiterhin den Wiederherstellungs-
  Link vom Server-Kommando `entsperren`.
- `/zwei-faktor` bleibt die Einrichtung für Konten **ohne** Faktor: mit aktivem Faktor leitet sie auch
  beim Absenden um (vorher ließ sich dort mit Sitzung und Passwort eine App neben einen Passkey hängen).
