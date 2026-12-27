# Benutzer und Einladungen: Umsetzung

[Zurück zum Handbuch](../../README.md)

## Benutzer

Die Seite **Benutzer** (`/benutzer`, erreichbar über „Verwaltung") zeigt jedes Konto — echte Menschen, keine Agenten
— und die offenen Einladungen. Bearbeiten (Name, E-Mail-Adresse, Rolle, entfernen, zweiten Faktor
zurücksetzen) steht unten unter „Konten bearbeiten", das Zurückziehen einer Einladung unter „Einladungen".

| Wer | Was |
| --- | --- |
| Betriebs-Admin (Recht `benutzer_sehen`); der Hauptbetreuer nur auf der Betreiber-Instanz, eine Betreuer-Person in der Vertretung | alle Konten, **auch den Betreuer-Zugang** (der Betrieb soll sehen, wer Zugriff auf sein System hat), und alle offenen Einladungen, gleich wer eingeladen hat; mit dem Recht `einladen` dazu der Knopf „Jemanden einladen" |
| Mitarbeiter, unbekannte Rolle | die neutrale 404 wie bei „Einladen", kein Eintrag „Verwaltung" |
| ohne Sitzung / ohne zweiten Faktor | das Tor wie bei jeder geschützten Seite: zur Anmeldung bzw. zur Einrichtung |

Je Konto eine Karte (Muster der Seite Agenten; der Prototyp hat keinen Benutzer-Bildschirm), geordnet nach Rolle
(Betreuer, Betriebs-Admin, Mitarbeiter), darin nach Name; das eigene Konto trägt „Sie":

| Angabe | Quelle |
| --- | --- |
| Name, E-Mail, Rolle | das Konto; die Rolle in Betriebssprache |
| Stand | aus dem zweiten Faktor (`cockpit.zweiter_faktor_aktiv`): **aktiv**; **Einrichtung offen** mit „verfällt in …" (72 Stunden nach der Anlage); **wird wiederhergestellt**, wenn ein aktives Konto entsperrt wurde — es verfällt nicht |
| Zweiter Faktor | „Passkey" (oder „2 Passkeys"), „Authenticator-App", beides mit „und", sonst „keiner" — die Passkeys aus ihrer Tabelle, TOTP aus der Funktion `cockpit.totp_aktiv` (Migration `0021`): die Spalte des Better-Auth-Plugins liest der Code nie selbst |
| Angelegt, zuletzt angemeldet | „vor …"; die Anmeldung aus dem Protokoll (`anmeldung_erfolgreich`, gelesen über `letzteAnmeldungen` in `protokoll.ts`), ohne je eine „noch nie" |
| Offene Einladung | Adresse, Rolle, wer eingeladen hat, „läuft ab in …"; eingelöste und abgelaufene stehen nicht da |

- **Gelesen wird nur, was die Seite zeigt** (`src/auth/benutzer-liste-speicher.ts`): kein Passwort-Hash, kein
  TOTP-Geheimnis, kein Ersatzcode, kein Token, keine Sitzung, keine IP. Alles wird maskiert, nichts verlinkt; die Seite
  ist `no-store`.
- Die Rolle kommt aus der Datenbank, nicht aus der Sitzung: eine Herabstufung nimmt die Seite sofort.

Getestet in `test/benutzer-liste.test.ts` (Stand, Faktor, Reihenfolge, „Sie", Zeiten), `test/benutzer-datenbank.test.ts`
(je Rolle mit echten Sitzungen: Betreuer und Admin sehen alles, der Mitarbeiter bekommt 404 und keinen Eintrag; nur
offene Einladungen; kein Geheimnis auf der Seite; Maskierung; Herabstufung wirkt sofort), `test/berechtigung.test.ts`
und `test/navigation.test.ts`.

## Konten bearbeiten

Auf der Seite Benutzer trägt jedes Konto, an dem der Ansehende etwas darf, den Knopf **Bearbeiten** (`/benutzer/:id`).
Entscheidungen vom 22.09.2026 (Spalte „Betreuer“: der Hauptbetreuer auf der Betreiber-Instanz):

| Aktion | Betreuer | Betriebs-Admin |
| --- | --- | --- |
| Name ändern (nur die Anzeige; angemeldet wird mit der E-Mail) | Admins und Mitarbeiter | Mitarbeiter |
| E-Mail-Adresse ändern (siehe unten) | Admins und Mitarbeiter | Mitarbeiter |
| Rolle ändern (Recht `rollen_aendern`) | Admin ↔ Mitarbeiter | – |
| Konto entfernen | Admins und Mitarbeiter | Mitarbeiter und andere Admins |
| Zweiten Faktor zurücksetzen | Admins und Mitarbeiter | Mitarbeiter |

- **Grundregel** (`src/auth/benutzer-bearbeiten.ts`, Recht `benutzer_bearbeiten`): man bearbeitet nur Konten mit
  **niedrigerer** Rolle als der eigenen. Den Betreuer bearbeitet in der Oberfläche niemand (seine Übergabe bleibt beim
  Server-Kommando), das eigene Konto auch nicht, und Betreuer wird niemand. Passwörter setzt niemand für andere.
  Die Datenbank schützt den Betreuer zusätzlich (0008). Eine Ausnahme: Ein Betriebs-Admin darf einen **anderen** entfernen, und nur
  das (`erlaubteAktionen`); die Seite des Kontos zeigt dann weder eigene Rollen noch eine beantragte Adresse. Die Vertretung zählt
  dafür nicht.
- **Betriebs-Admin entfernen** (`src/auth/admin-entfernen.ts`), von der Seite des Kontos wie von Verwaltung › System ›
  Betriebs-Admins (`POST …/:id/entfernen`, dann `…/bestaetigen`; Recht `betriebs_admins_betreuen`, auch ohne Mailversand). In einer
  Transaktion, unter einer Sperre, die gleichzeitige Entfernungen nacheinander laufen lässt: Der Handelnde besteht noch mit
  zweitem Faktor, das Ziel ist noch Betriebs-Admin, und danach bleibt ein anderer Betriebs-Admin mit zweitem Faktor. Sonst `409`
  („Das ist der letzte Betriebs-Admin mit Zugang. …“). Nur für den Hauptbetreuer auf der Betreiber-Instanz gilt die letzte Regel
  nicht. Danach die Sicherheitsmail „Betriebs-Admin entfernt“ an die übrigen.
- **Zwei Schritte:** `POST /benutzer/:id/aendern` zeigt nur die Bestätigungsseite; erst `POST /benutzer/:id/bestaetigen`
  ändert. Beide verlangen **Herkunft** (`Origin`/`Referer` ist die eigene Adresse) und **frische Anmeldung**. Ist die
  Sitzung älter als 15 Minuten, folgt die [Bestätigung direkt in der Aktion](anmeldung.md#bestätigung-direkt-in-der-aktion); die Seite zeigt ihre Formulare
  in jedem Fall. Die Ausführung verlangt die **signierte Bestätigung** (Handelnder, Ziel, Aktion, Wert, zehn Minuten; `src/auth/bestaetigung.ts`, dieselbe
  wie beim Update-Antrag).
- **Dreimal geprüft:** auf der Seite (welche Formulare), vor der Bestätigung und bei der Ausführung — dort an der
  gesperrten Zeile, in derselben Transaktion wie Änderung und Protokolleintrag (`benutzer-bearbeiten-speicher.ts`). Wird
  das Konto dazwischen befördert oder der Handelnde herabgestuft, ändert sich nichts.
- **Nichts verraten:** ohne Recht, zu einem unbekannten Konto oder einem, an dem der Zugang nichts darf, antwortet jede
  der drei Routen mit derselben neutralen 404.
- **Zurücksetzen** ist das Entsperren des Server-Kommandos (auch in der Oberfläche):
  alle Faktoren, das Passwort und die Sitzungen entwertet, die Push-Abos abgemeldet, und der Link zur Wiederherstellung (3 Stunden)
  erscheint
  **genau einmal** auf der Ergebnisseite (`no-store`), zur persönlichen Übergabe.
- **Entfernen** löscht nie physisch, es markiert (siehe [Nie löschen](nie-loeschen.md)): der Zugang wird
  entwertet (Faktoren ins Archiv, Sitzungen beendet, Passwort ohne Urbild), die Adresse durch einen Platzhalter ersetzt
  und damit wieder frei. Die Push-Abos sind abgemeldet. Das Konto bleibt im Bestand, das Protokoll auch. In derselben Transaktion
  verfällt, was das Konto für andere angestoßen hat (`vomKontoAngestossenesVerfallen` in `src/auth/konto-loeschen.ts`): seine
  offenen Einladungen, die Wiederherstellungs-Links, die es ausgestellt hat (`zugang_wiederherstellung.ausgestellt_von`,
  Migration `0092`), und die von ihm beantragten Adressänderungen. Links und Anträge eines entfernten Kontos weist auch das
  Einlösen ab.
- **Gesperrt** (aktiv gewesen, kein zweiter Faktor mehr; die Seite sagt „wird wiederhergestellt“) heißt überall dasselbe: keine
  Sicherheitsmail, keine Chat-Mail, kein Push. Eine Ausnahme: die Mail an das Konto, dass sein zweiter Faktor unter Benutzer
  zurückgesetzt wurde ([Zustellung](../ereignisse.md)).
- **Protokoll:** `name_geaendert`, `rolle_geaendert` (`von`, `an`), `konto_entfernt` (`rolle`), je verfallene Einladung
  `einladung_zurueckgezogen`, `konto_entsperrt` mit
  `weg: oberflaeche` — Akteur das handelnde Konto, Ziel das bearbeitete (Migration `0022`).
- **E-Mail-Adresse ändern** (Migration `0023`): angemeldet wird mit der E-Mail, deshalb **beantragt** die Aktion
  nur. Der erste Schritt prüft die Form und, erst nach der frischen Anmeldung, ob die Adresse frei ist (nicht die bisherige, kein anderes Konto, keine offene
  Einladung, kein offener Antrag eines anderen Kontos). Die Ausführung legt den Antrag an (Tabelle `email_aenderung`, nur
  der Hash des Tokens, 24 Stunden, je Konto und je Adresse höchstens einer offen), schickt an die **neue** Adresse den
  Link `/email-bestaetigen/<token>` und an die **bisherige** einen Hinweis ohne Adresse und ohne Link. Geht die erste Mail
  nicht raus, wird der Antrag verworfen; geht nur der Hinweis nicht raus, gilt der Antrag, und die Seite sagt es. Ohne
  Mailversand (SMTP) oder feste Basis-URL gibt es die Aktion nicht. Die Seite des Kontos zeigt eine offene Adresse.
- **Bestätigen** (`/email-bestaetigen/<token>`, ohne Anmeldung, in der Allowlist des Tors; ohne Token neutral): `GET`
  zeigt nur die neue Adresse und einen Knopf — Mailprogramme öffnen Links oft von selbst —, erst `POST` (mit Herkunft)
  löst ein, mit einer einzigen bedingten Anweisung, genau einmal. Dann gilt die neue Adresse, offene Einladungen an sie
  verfallen, und das Protokoll hält `email_geaendert` fest (Akteur `email_bestaetigung`). Hat die Adresse inzwischen ein
  anderes Konto, ändert sich nichts. Kaputte, unbekannte, abgelaufene, eingelöste Links: die neutrale 404. Im Protokoll
  steht nie eine Adresse.

Getestet in `test/benutzer-bearbeiten.test.ts` (die Regel: jede Kombination aus Rolle, Ziel und Aktion; frische
Anmeldung), `test/bestaetigung.test.ts`, `test/benutzer-bearbeiten-speicher-datenbank.test.ts` (Transaktion, Prüfung an
der gesperrten Zeile, Schutz des Betreuers) und `test/benutzer-bearbeiten-datenbank.test.ts` (der ganze Weg mit echten
Sitzungen: Matrix, Ausführung, Link zur Wiederherstellung; ohne frische Anmeldung, fremde oder fehlende Herkunft,
geänderter Wert, fremdes Ziel, fremde Aktion, fremder Handelnder, Beförderung und Herabstufung dazwischen ändern nichts).
E-Mail-Adresse: `test/email-aenderung-mail.test.ts` (Mailtexte), `test/email-aenderung-datenbank.test.ts` (Antrag, belegte
Adressen, einmaliges und gleichzeitiges Einlösen, Ablauf) und `test/email-aendern-datenbank.test.ts` (der ganze Weg mit
echten Sitzungen und abgefangenen Mails, ohne und mit defektem Mailversand).
Betriebs-Admins entfernen: `test/admin-entfernen-datenbank.test.ts`. Gesperrte Konten: `test/gesperrte-konten-datenbank.test.ts`.

## Einladungen

Weitere Zugänge entstehen ausschließlich per E-Mail-Einladung; eine
Selbstregistrierung gibt es nicht. Das Formular unter `/einladung` erreicht
nur, wer **angemeldet** ist, einen **aktiven zweiten Faktor** besitzt und laut
„Rollen" jemanden einladen darf (Betreuer, Betriebs-Admin, der auch weitere Betriebs-Admins, und ein Mitarbeiter mit dem Recht
`einladen`, nur Mitarbeiter) — jeder andere
Zustand bekommt dieselbe neutrale 404-Antwort. Die Regel steht an einer Stelle
(`einladbareRollen`/`darfEinladen` in `src/auth/berechtigung.ts`) und wird vor
jeder Route dieses Bereichs erzwungen.

Die Einladung trägt ein Token aus 32 Byte Zufall und die **Rolle** des
Eingeladenen (Spalte `einladung.rolle`, nie `betreuer`); gespeichert wird vom Token
nur der SHA-256-Hash. Sie gilt **3 Stunden** (nicht 24 wie das Erststart-Token), lässt
sich genau einmal einlösen und wird durch eine neue Einladung an dieselbe
Adresse entwertet. Unter `/einladung/<token>` legt die eingeladene Person Name
und Passwort fest; das Konto entsteht mit der Rolle **aus der Einladung**, nie mit einem
Wert aus dem Formular. Ohne Rollenangabe gilt `betrieb_mitarbeiter`.
Anschließend greift dieselbe 2FA-Pflicht wie beim Erststart.

**Zurückziehen** lässt sich eine offene Einladung auf drei Seiten, immer ohne Bestätigung und ohne Rückfrage
(`POST <seite>/einladungen/:nummer/zurueckziehen`, `src/server/routes/einladung-zurueckziehen.ts`):

| Seite | welche Einladungen | wer |
| --- | --- | --- |
| Benutzer | die Rollen, die der Zugang selbst einladen darf | mit `benutzer_sehen` |
| Betriebs-Admins | an Betriebs-Admins | mit `betriebs_admins_betreuen` |
| Betreuer-Personen | in die Betreuung | der Hauptbetreuer; die Liste sieht jede Betreuer-Person |

Eine einzige Anweisung entwertet die Einladung und protokolliert `einladung_zurueckgezogen` (`einladung_id`, `rolle`). Alles,
was nicht (mehr) zurückzuziehen ist, angenommen, abgelaufen, unbekannt oder nicht erlaubt, meldet „Diese Einladung ist nicht mehr
offen.“ Der Link antwortet danach wie ein unbekannter. Eine Einladung eines entfernten Kontos gilt beim Einlösen nie. Getestet in
`test/einladung-zurueckziehen-datenbank.test.ts`.

Rollen sind seit Migration `0003_rollen` ein Feld des Benutzers, unbekannte Werte lässt eine
CHECK-Bedingung nicht zu; `0008_betreuer` ergänzt `betreuer`.
