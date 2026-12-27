# Anmeldung: Umsetzung

[Zurück zum Handbuch](../../README.md)

## Das Tor

Die Wurzelseite ist **nicht** öffentlich: ohne Sitzung führt jede geschützte
Adresse mit `303` auf `/anmelden`. Ein zentrales Tor
(`torEntscheidung` in `src/auth/zwei-faktor-tor.ts`) entscheidet das an genau
einer Stelle und arbeitet *deny by default* — ohne Sitzung ist nur eine
ausdrückliche Liste erreichbar: `/anmelden*`, `/erststart/<token>`,
`/einladung/<token>`, `/zugang-wiederherstellen/<token>`, `/gesund`, `/abmelden`. Zwei Ausnahmen bekommen ohne
Sitzung bewusst keine Umleitung, sondern dieselbe neutrale 404-Seite wie eine
fehlende Route:

- `/einladung` (das Formular) — dieselbe Antwort für
  „nicht angemeldet", „falsche Rolle" und „kein Token". Ebenso `/zugang-wiederherstellen`
  ohne Token.
- `/api/auth/*` (die rohen Better-Auth-Endpunkte) — in **jedem** Zustand, auch
  mit Sitzung; siehe den folgenden Abschnitt.

### Zweiter Faktor aktiv — eine Quelle

Ob ein Konto einen aktiven zweiten Faktor hat, entscheidet **eine** Stelle: die
Datenbank-Funktion `cockpit.zweiter_faktor_aktiv` (Migration `0011`). Tor,
Rechteprüfung, Einrichtungsseite, Betreuerübergabe und der Trigger, der
`aktiviert_am` setzt, fragen alle sie und nicht die Spalte `twoFactorEnabled`.

Warum: Die Spalte setzt das Better-Auth-Plugin nur für TOTP. Ein Passkey
würde sie nicht setzen. Wer sie direkt liest, hielte ein Konto mit Passkey für
ungeschützt, und der 72-h-Verfall löschte es. Für den Passkey wurde deshalb
nur sie erweitert (`CREATE OR REPLACE`, Migration `0012`: TOTP **oder** ein Passkey), ohne
eine der Stellen anzufassen: Ein Konto mit Passkey kommt durch das Tor, die
Einrichtungsseite schickt es weiter, der Trigger setzt `aktiviert_am`.

- Im Code liest **niemand** die Spalte; `test/zweiter-faktor.test.ts` prüft das per
  Quelltext-Scan (Kommentare ausgenommen). Nur die Migrationen dürfen sie nennen.
- Die Funktion bekommt die **Zeile** (`cockpit."user"`), nicht die Konto-ID: Der Trigger
  prüft den neuen Zustand (`NEW`) einer noch nicht geschriebenen Zeile; eine Funktion, die
  per ID nachschlägt, sähe dort noch den alten. Sie liefert immer wahr oder falsch, nie
  NULL.
- Der Wert kommt bei jeder Anfrage aus der Datenbank, nicht aus dem Sitzungsobjekt: eine
  Änderung wirkt sofort, auch bei einer laufenden Sitzung.
- **Kosten** (gemessen, Abfragen je Anfrage mit Sitzung, vorher → nachher): Seite hinter
  dem Tor 2 → 3, Einladungsformular 8 → 9, Einrichtungsseite 4 → 6, ohne Sitzung 0 → 0. Es
  sind Zugriffe über den Primärschlüssel. Das Einladungsformular prüft Tor, Haken und
  Handler je für sich (bewusst unabhängig), Rolle und Faktor kommen dort in einer Abfrage.
- Auch der **Anmeldeschritt** fragt sie: ob nach dem Passwort ein zweiter Schritt
  folgt, entscheidet nicht mehr allein `twoFactorRedirect` des Plugins (das kennt nur TOTP),
  sondern `zweiter_faktor_aktiv` (siehe „Anmeldung mit Passkey").

### Passkey einrichten

Die Einrichtungsseite `/zwei-faktor` bietet neben der Authenticator-App (TOTP) einen
**Passkey** an: gleichwertig, empfohlen. Ablauf:

1. Das Passwort bestätigen. Ein kleines Skript holt die Optionen
   (`POST /zwei-faktor/passkey/optionen`).
2. Das Gerät verlangt PIN oder Biometrie und signiert die Challenge.
3. `POST /zwei-faktor/passkey/pruefen` prüft die Antwort. Bei Erfolg entsteht der Passkey, das
   Konto hat einen aktiven zweiten Faktor (`aktiviert_am` gesetzt, das Tor lässt es durch), und die
   Seite zeigt **einmal** zehn Ersatzcodes an (`Cache-Control: no-store`). Im Protokoll steht
   `zweiter_faktor_eingerichtet` mit `faktor: passkey`, ohne Adresse, Namen oder Kennung des Geräts.

Was dabei gilt:

- **Bibliothek:** `@simplewebauthn/server` direkt, nicht das Better-Auth-Plugin
  `@better-auth/passkey`. Das Plugin zielt auf die Anmeldung *ohne* Passwort und öffnet rohe
  Endpunkte; die Registrierung läuft stattdessen über eigene Routen im Prozess. Die Freigabeliste
  unter `/api/auth` bleibt unverändert.
- **rpID und Herkunft** kommen ausschließlich aus der festen Basis-URL: die Domain ohne
  Port, die Herkunft mit Port. **Ein Domainwechsel macht jeden Passkey ungültig** — er ist eine
  Migration, keine Einstellung; die Konten müssen ihre Passkeys danach neu einrichten. Eine
  Basis-URL mit IP-Adresse oder mit `http` außerhalb von `localhost` weist das Cockpit beim Start
  ab (der Browser lehnte WebAuthn dort ohnehin ab). Ohne Basis-URL gibt es keine Passkey-Routen.
- **`userVerification: required`**, Attestation `none`: der Passkey soll allein ein zweiter Faktor
  sein. Ein Gerät, das keine Benutzerprüfung kann, nimmt TOTP.
- **Challenge** in der Datenbank (`cockpit.passkey_vorgang`): eine je Konto, fünf Minuten gültig,
  **einmal** — sie wird beim Prüfen verbraucht, auch bei einem Fehlschlag.
- **Nur für Konten ohne aktiven zweiten Faktor.** Sonst genügten Sitzung und Passwort, um einen
  fremden Passkey neben TOTP zu hängen. Weitere Passkeys und das Entfernen
  gehören auf die Seite `/sicherheit`, die den vorhandenen Faktor verlangt
  ([Zweite Faktoren verwalten](konto.md#zweite-faktoren-verwalten-sicherheit)). Wer dort einen Faktor entfernt, beendet alle
  anderen Sitzungen.
- **Ersatzcodes** aus einer eigenen Tabelle (`cockpit.ersatzcode`, nur Argon2id-Hash, einmal
  gültig): die Better-Auth-Codes gibt es nur bei aktivem TOTP (gemessen:
  `TWO_FACTOR_NOT_ENABLED`). Sie einzulösen geschieht bei der Anmeldung. Die Entsperrung bei Verlust aller
  Faktoren übernimmt das Zurücksetzen durch Betriebs-Admin, Betreuer oder Konsole.
- **Browser-Skript:** `assets/js/passkey.js`, vom Cockpit selbst unter
  `/zwei-faktor/passkey/skript.js` ausgeliefert (hinter dem Tor, kein zusätzliches Paket; für die
  Anmeldung dieselbe Datei unter `/anmelden/passkey/skript.js`). Ohne
  JavaScript oder ohne WebAuthn bleibt das Passkey-Formular verborgen; TOTP funktioniert weiter.
  Das Image bringt den Ordner `assets` mit, fehlt er, startet die Anwendung nicht.

Von Hand ausprobieren, ohne Gerät: in Chrome die Entwicklerwerkzeuge öffnen, den Tab
„WebAuthn" wählen, „Enable virtual authenticator environment" einschalten und einen
Authenticator mit „Supports user verification" anlegen (Protokoll `ctap2`, Transport
`internal`, „Supports resident keys" an).

### Anmeldung mit Passkey

Nach dem Passwort gibt es einen **Anmeldevorgang ohne Sitzung** (`cockpit.anmeldevorgang`), sobald
das Konto **irgendeinen** aktiven zweiten Faktor hat. Auf der Codeseite `/anmelden/code` stehen
dann Passkey (wenn das Konto einen hat), TOTP-Code und Ersatzcode zur Wahl. Eine Sitzung entsteht
erst nach dem erfolgreichen zweiten Schritt; zwischen den Schritten gibt es nirgends eine.

- **Der zweite Schritt hängt an `zweiter_faktor_aktiv`, nicht nur an `twoFactorRedirect`.** Ein
  Konto nur mit Passkey bekommt von Better Auth nach dem Passwort trotzdem eine Sitzung angelegt;
  die Anwendung beendet sie selbst, bevor der Browser sie sieht (`signOut`), und legt den
  Anmeldevorgang an. Ein Konto mit TOTP behält den `two_factor`-Cookie von Better Auth.
- **Ablauf des Passkeys:** `POST /anmelden/passkey/optionen` (die Challenge steht in der Zeile des
  Vorgangs, Migration `0013`), das Gerät signiert, `POST /anmelden/passkey/pruefen` prüft. Die
  Challenge ist **einmal** verbrauchbar (auch bei einem Fehlschlag), fünf Minuten gültig und an den
  Vorgang gebunden. Der Passkey muss zum Konto des Vorgangs gehören; Herkunft, rpID und
  Benutzerprüfung wie bei der Einrichtung.
- **Signaturzähler:** Er muss steigen. Ein zurückgegangener oder gleicher Zähler wird abgelehnt und
  als `anmeldung_fehlgeschlagen` mit `schritt: passkey_zaehler` protokolliert — möglicherweise ein
  kopierter Passkey. Der Vergleich ist eine einzige Datenbankanweisung (atomar). Ein Gerät ohne
  Zähler (synchronisierte Passkeys liefern immer 0) bleibt zulässig: 0 gespeichert, 0 geliefert.
  Die Bibliothek vergleicht den Zähler nicht selbst, damit der Fall protokolliert werden kann.
- **Ratenbegrenzung:** derselbe Zähler `code-konto` für Passkey, TOTP und Ersatzcode: fünf
  Fehlversuche in 15 Minuten je Konto, dieselbe neutrale Meldung („Der Code stimmt nicht."), erst
  reservieren, dann prüfen. Optionen zu holen zählt nicht, jeder Prüfversuch schon; eine Eingabe von
  falscher Form (kein JSON, leer) verbraucht kein Budget.
- **Ersatzcode:** für ein Konto mit Passkey aus `cockpit.ersatzcode`, jeder Code einmal, das
  Verbrauchen eine einzige bedingte Anweisung. Die Better-Auth-Codes eines TOTP-Kontos gelten
  unverändert.
- **Protokoll:** Erfolg `anmeldung_erfolgreich` mit `schritt: code`, `faktor: passkey`; Fehlschlag
  `anmeldung_fehlgeschlagen` mit `faktor: passkey`. Nie eine Kennung des Geräts.
- **Die Sitzung nach dem Passkey** legt ein nur-serverseitiger Endpunkt an
  (`src/auth/sitzung-anlegen.ts`, `createAuthEndpoint.serverOnly`, so definiert Better Auth auch
  `generateTOTP`): Better Auths eigene Bausteine, derselbe Cookie und dieselben Attribute wie bei
  jeder Sitzung. Er ist über HTTP nicht erreichbar (gemessen: 404, auch über Better Auths eigenen
  Router), die Liste unter `/api/auth` bleibt unverändert. **Er legt für jedes Konto ohne weitere
  Prüfung eine Sitzung an;** deshalb darf ihn nur `routes/anmelden.ts` aufrufen, nach einem
  geprüften Nachweis (`test/sitzung-anlegen.test.ts` prüft das per Quelltext-Scan).
- **Ohne JavaScript** bleibt das Passkey-Formular verborgen; TOTP und Ersatzcode funktionieren.
  Die Anmeldung ohne Passwort steht im nächsten Abschnitt, die Verwaltung der Faktoren unter
  [Mein Konto](konto.md#zweite-faktoren-verwalten-sicherheit).

### Anmeldung nur mit Passkey

Auf `/anmelden` gibt es neben E-Mail und Passwort den Knopf **„Mit Passkey anmelden“**. Kann der
Browser Conditional UI (Safari, Chrome, iOS), bietet schon das E-Mail-Feld den Passkey im Autofill
an (`autocomplete="username webauthn"`). Das Gerät prüft PIN oder Biometrie, danach ist man
angemeldet — **ohne Passwort und ohne zweiten Schritt**. Ein Passkey ist Besitz (der Schlüssel liegt
im Gerät) und Benutzerprüfung in einem, also schon zwei Faktoren.

- **Ablauf:** `POST /anmelden/passkey-direkt/optionen` liefert Optionen **ohne** `allowCredentials`
  und mit `userVerification: required`; sie nennen weder Konto noch Passkey. Die Challenge steht in
  `cockpit.passkey_direkt` (Migration `0078`) und wird über sich selbst gefunden: das Gerät signiert
  sie in `clientDataJSON` mit. `POST /anmelden/passkey-direkt/pruefen` verbraucht sie (auch bei
  einem Fehlschlag), bestimmt das Konto über die Kennung des Passkeys, verlangt einen passenden
  `userHandle`, falls das Gerät einen schickt, und prüft wie im zweiten Schritt (Signatur,
  Herkunft, rpID, Benutzerprüfung, Zähler).
- **Grenzen:** Herkunft wie bei jedem Formular. Vor der Prüfung zählt der IP-Zähler des
  Passwortschritts (`passwort-ip`, 20 in 15 Minuten; ein Erfolg schreibt ihn gut), danach der
  Kontozähler des zweiten Schritts (`code-konto`, fünf in 15 Minuten). Eine Sperre aus dem zweiten
  Schritt gilt also auch hier und umgekehrt. Optionen zu holen zählt nicht; je Adresse bleiben
  höchstens zehn Challenges offen, abgelaufene räumt jeder Abruf ab.
- **Eine Meldung für jeden Fehlschlag:** „Die Anmeldung mit dem Passkey ist nicht gelungen.“ — ob es
  den Passkey gibt, ob das Konto gesperrt ist oder die Signatur nicht stimmt, sagt die Antwort nicht.
- **Protokoll:** Erfolg `anmeldung_erfolgreich` mit `schritt: passkey`, `faktor: passkey`, dazu der
  Hinweis „Neue Anmeldung“ wie bei jeder Anmeldung. Ein Fehlschlag mit einem bekannten Passkey
  `anmeldung_fehlgeschlagen` am Konto (`schritt: passkey` oder `passkey_zaehler`); ein unbekannter
  Passkey hinterlässt keinen Eintrag, sonst wüchse das Protokoll mit erfundenen Kennungen.
- **Abschalten:** `COCKPIT_PASSKEY_DIREKT=aus` (Standard: an). Ohne feste Basis-URL gibt es den Weg
  ohnehin nicht. E-Mail und Passwort mit zweitem Schritt bleiben immer.
- **Entfernte Konten** haben keine Passkeys mehr (archiviert), Sitzungen gelöschter Konten verwirft
  der Sitzungs-Hook, und die Gültigkeit einer Betreuer-Person prüft das Tor bei jeder Anfrage — der
  Weg ohne Passwort umgeht davon nichts.

## Bestätigung direkt in der Aktion

Heikle Aktionen verlangen eine **frische Anmeldung** (`frischAngemeldet` in `src/auth/benutzer-bearbeiten.ts`): die Sitzung ist
höchstens 15 Minuten alt, oder es gilt noch eine Bestätigung mit einem zweiten Faktor. Fehlt beides, weist die Route nicht ab, sondern
zeigt die Bestätigungsseite (`src/server/frische.ts`, `views/aktion-bestaetigen.eta`). Das gilt für: Agenten-Token erzeugen, Secret
setzen und entfernen, Modul installieren und aktualisieren, Konto bearbeiten, eigene Rollen vergeben und entziehen, Person der
Betreuung einladen, Zugang eines Betriebs-Admins wiederherstellen, Betriebs-Admin entfernen und Vertretung erteilen (nicht beenden).
Eine Einladung zurückzuziehen verlangt das nicht.

Die Formulare der Seite gehen an **dieselbe Adresse** wie die Aktion und tragen deren Eingaben versiegelt im Feld `__bestaetigung`.

### Reihenfolge

`preHandler: frische.kette(…)` an der Route:

1. Recht und Herkunft. Ohne sie gibt es die bisherige Abweisung und nie eine Bestätigungsseite.
2. Nur mit `__bestaetigung`: Herkunft, Sitzung, Siegel öffnen und mit Sitzung, Konto und Adresse vergleichen. Ist die Einmal-Nummer
   schon verbraucht, endet die Anfrage hier; ein neu geladenes Ergebnis zählt so nicht als Fehlversuch.
3. Faktor prüfen (`src/server/faktor-nachweis.ts`).
4. Einmal-Nummer verbrauchen, unteilbar: auch bei gleichzeitigen Anfragen läuft die Aktion höchstens einmal.
5. Bestätigungs-Cookie setzen, die Eingaben wieder einsetzen, **Recht und Herkunft noch einmal prüfen**.

Danach läuft die Route mit allen ihren Prüfungen, als wäre das Formular eben erst abgeschickt worden. Im Handler stehen reine
Formfehler **vor** `frischAngemeldet`: für eine Eingabe, die nichts bewirkt, soll sich niemand bestätigen. Ob es zu einer
E-Mail-Adresse schon ein Konto, eine Einladung oder einen Antrag gibt, erfährt man erst **nach** der Bestätigung. Vor der
Bestätigung wird nichts geschrieben.

### Siegel und Nachweis

- **Siegel** (`src/auth/versiegelt.ts`): AES-256-GCM, an Sitzung, Konto und Adresse gebunden, 10 Minuten gültig, höchstens 256 KiB. Unter
  den Eingaben kann ein Secret sein; im Klartext steht es nie in der Seite.
- **Nur im Speicher:** Schlüssel und verbrauchte Einmal-Nummern leben im Prozess, unabhängig von `COCKPIT_SCHLUESSEL`. Nach einem
  Neustart gilt kein altes Siegel mehr.
- **Faktor** (`src/server/faktor-nachweis.ts`): Passkey, Code der App oder Ersatzcode, nie das Passwort. Fehlversuche zählen auf
  `code-konto`, dasselbe Budget wie der Codeschritt der Anmeldung: fünf in 15 Minuten. Protokoll `faktor_bestaetigt`, dazu
  `ersatzcode_verwendet` und `sperre_ausgeloest`.
- **Danach:** Das Cookie `__Host-faktor-bestaetigt` ist dasselbe wie unter [`/sicherheit`](konto.md#zweite-faktoren-verwalten-sicherheit)
  und gilt 10 Minuten für diese Sitzung.
- **Antworten:** Bestätigungsseite `403`, unpassendes oder abgelaufenes Siegel `400` (immer dieselbe Meldung, der Grund steht nur im
  Log), schon verarbeitet `409`, zu große Eingaben `413` mit dem Hinweis, sich zuerst unter `/sicherheit` zu bestätigen.
- Eingaben, Siegel und Codes stehen nie im Log.

Getestet in `test/bestaetigung-aktion-datenbank.test.ts` und `test/bestaetigung-aktionen-datenbank.test.ts`.
