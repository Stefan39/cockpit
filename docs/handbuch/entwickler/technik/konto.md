# Mein Konto: Umsetzung

[Zurück zum Handbuch](../../README.md)

**Mein Konto** (`/konto`) ist für jedes angemeldete Konto da. Die alte Adresse `/einstellungen` leitet hierher, `/mehr` auf
`/verwaltung` (ohne Verwaltungsrecht auf das Dashboard).

## Darstellung

„Dunkle Ansicht“, „Helle Ansicht“, „Wie Standard“ oder „Wie Gerät“. Die Wahl gilt für das Konto auf jedem Gerät, auch ohne Cookie. „Wie Gerät“ folgt
dem jeweiligen Gerät und geht dem Standard der Instanz vor (Verwaltung → Erscheinungsbild); es wird nur angeboten, solange die
Instanz keinen festen Standard (Hell oder Dunkel) hat. „Wie Standard“ nimmt die eigene Wahl zurück: es erscheint, sobald das Konto
selbst gewählt hat und die Instanz einen Standard setzt. Ohne Wahl gilt dieser Standard. Die Anmeldeseite kennt das Konto noch
nicht und folgt dem Cookie des Browsers, sonst dem Gerät.

![Mein Konto im hellen Modus](../../bilder/konto-darstellung-hell.png)

## Meldungen an Sie

- Es erscheint nur, was das Konto sehen darf: ohne das Recht „Technik sehen“ fehlen „Update verfügbar“ und „Freigabe wartet“.
  „Modul-Update verfügbar“ steht nur da, wenn das Konto Module installieren darf. Sicherheitsereignisse stehen nur da, wenn sie
  das eigene Konto betreffen können.
- Sicherheitsmails („Neue Anmeldung“, „Zugangsdaten geändert“) sind fest und nicht abschaltbar, Push dazu ist wählbar.
- „Mail an mich“ gibt es nur mit Mailversand, „Push“ nur, wenn Push eingerichtet ist. Sonst zeigt die Zeile einen Strich.
  Ein Push kommt nur auf Geräten an, die das Konto unter „Benachrichtigungen“ angemeldet hat.
- Die Nachricht nennt das Ereignis und führt ins Cockpit, ohne Fachdaten. Verliert das Konto das Recht, kommt nichts mehr an. Eine
  Admin-Vertretung erweitert die Auswahl nicht: es zählt nur, was das eigene Konto sehen darf.
- Eine Auswahl mit einem unerlaubten Eintrag verwirft `POST /konto/wege` ganz (`422`).

## Zweite Faktoren verwalten (`/sicherheit`)

„Anmeldung & Sicherheit", erreichbar über den Abschnitt oben auf „Mein Konto“, für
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
- **Entfernen meldet andere Geräte ab:** In derselben Transaktion enden alle Sitzungen des Kontos außer der eigenen
  (`src/auth/andere-sitzungen.ts`, wie beim Passwortwechsel), auch wenn die eigene mit dem entfernten Passkey begann. Die
  Rückfrage sagt das vorher. Protokoll `sitzungen_beendet` mit `anzahl`, nur wenn welche endeten. Push-Abos bleiben bestehen.
- **Nie löschen:** Passkey und App gehen über den Trigger aus `0025` ohne Geheimnis ins
  `zugangsmittel_archiv`, wer entfernt hat, steht im Protokoll. Ersatzcodes werden entwertet
  (`entwertet_am`, Migration `0042`), nicht gelöscht.
- **Ersatzcodes in einer Tabelle:** „Neu erzeugen" entwertet alle bisherigen, auch die der App
  (Better Auth; nur-serverseitiger Endpunkt `src/auth/app-ersatzcodes.ts`). Beim Einrichten der App
  neben einem Passkey entstehen keine sichtbaren neuen Codes; die bisherigen gelten weiter.
- **Protokoll:** `faktor_bestaetigt`, `zweiter_faktor_hinzugefuegt`, `zweiter_faktor_entfernt`,
  `ersatzcodes_erneuert` (jeweils mit `faktor`, nie der Gerätename). **Hinweis-Mail** an die eigene
  Adresse nach jeder Änderung, ohne Link und ohne Code.
- **Passwort ändern (`/sicherheit/passwort`):** nach derselben frischen Bestätigung durch
  einen Faktor, **nicht** durch das bisherige Passwort — so lässt sich auch ein vergessenes Passwort
  ersetzen, solange man noch irgendwo angemeldet ist. Regeln wie bei Einladung und Wiederherstellung
  (12 bis 1024 Zeichen, zweimal eingeben). Danach sind alle **anderen** Sitzungen beendet, die
  eigene bleibt. Protokoll `passwort_geaendert` (mit `anzahl` der beendeten Sitzungen), Hinweis-Mail
  an die eigene Adresse. Wer nirgends mehr angemeldet ist, braucht weiterhin den
  Wiederherstellungs-Link vom Server-Kommando `entsperren`.
- `/zwei-faktor` bleibt die Einrichtung für Konten **ohne** Faktor: mit aktivem Faktor leitet sie auch
  beim Absenden um (vorher ließ sich dort mit Sitzung und Passwort eine App neben einen Passkey hängen).
