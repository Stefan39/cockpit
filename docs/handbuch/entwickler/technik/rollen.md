# Rollen: Umsetzung

[Zurück zum Handbuch](../../README.md)

## Rollen

Jedes Konto hat genau **eine** Rolle:

| Rolle | Wer | Rechte | Wie sie entsteht |
| --- | --- | --- | --- |
| `betreuer` | wer die Instanz betreut | alle Rechte **außer** den Fachdaten und der Benutzerverwaltung des Kunden: nicht `betreuer_zugriff_freigeben`, nicht `benutzer_sehen`, nicht `benutzer_bearbeiten`, nicht `rollen_verwalten` (damit auch keine Ansicht als Rolle). Dazu als einziger `rohbefunde_sehen`, `technik_sehen`, `update_beantragen` und `betriebs_admins_betreuen`. Einladen darf er nur einen Betriebs-Admin, und nur, solange es keinen aktiven gibt (siehe unten). **Auf der Betreiber-Instanz** (`COCKPIT_BETREIBER_INSTANZ=ja`) hat der **Hauptbetreuer** alle Rechte; eine weitere Betreuer-Person hat dort die Rechte wie bei einem Kunden (Entscheidung vom 16.12.2026) | nur durch den Erststart und die Übergabe |
| `betriebs_admin` | Betriebs-Admin beim Kunden | Mitarbeiter und weitere Betriebs-Admins einladen; `benutzer_sehen` (Seite Benutzer); `benutzer_bearbeiten` an Mitarbeitern, an anderen Betriebs-Admins nur zum Entfernen; `erscheinungsbild_aendern` (App-Symbol); `rollen_verwalten` (eigene Rollen); `module_installieren`; `chat_nutzen`; als einziger `betreuer_zugriff_freigeben` | Einladung durch einen Betriebs-Admin (Entscheidung vom 16.12.2026), durch die Betreuung nur, solange es keinen aktiven Betriebs-Admin gibt (siehe unten), oder am Server (`einladung --rolle betriebs_admin`). Jede Einladung eines Betriebs-Admins durch einen Betriebs-Admin und jedes Einlösen einer Betriebs-Admin-Einladung meldet eine Sicherheitsmail an alle Betriebs-Admins („Weiterer Betriebs-Admin eingeladen“, „Neuer Betriebs-Admin“; ohne Adresse, ohne Link) |
| `betrieb_mitarbeiter` | alle weiteren Zugänge | nur `chat_nutzen` | Einladung durch Betriebs-Admin oder durch einen Mitarbeiter mit `einladen` |

Die Betreuung eines Kunden sieht dessen Mitarbeiter nicht. Damit sich kein Betrieb aussperrt, bleibt ihr ein
Notweg: unter Verwaltung › System › **Betriebs-Admins** (`betriebs_admins_betreuen`) sieht sie die Betriebs-Admins,
lädt einen neuen ein (nur, wenn es keinen aktiven Betriebs-Admin gibt), zieht offene Einladungen an Betriebs-Admins zurück,
stellt den Zugang eines Betriebs-Admins wieder her (zweiten Faktor zurücksetzen) und entfernt sein Konto, solange ein anderer
Betriebs-Admin mit zweitem Faktor bleibt ([Konten bearbeiten](benutzer.md#konten-bearbeiten)). Wiederherstellen und Entfernen
verlangen [frische Anmeldung](anmeldung.md#bestätigung-direkt-in-der-aktion) und eine Bestätigung, stehen im Protokoll (`konto_entsperrt` bzw. `konto_entfernt`, Akteur ist der Betreuer) und
lösen eine Sicherheitsmail an die Betriebs-Admins mit Zugang aus. Der Link zur Wiederherstellung geht **nur per Mail an die Adresse des Betriebs-Admins** und wird der Betreuung nie angezeigt, damit sie ihn nicht selbst einlösen und das Konto übernehmen kann. Ohne Mailversand (SMTP) ist das Wiederherstellen dort nicht möglich; am Server bleibt der Befehl `entsperren`.

![Verwaltung › System › Betriebs-Admins](../../bilder/verwaltung-betriebs-admins-desktop.png)

Eine [Vertretung auf Zeit](betreuung.md#vertretung-auf-zeit) hat bei Konten die Reichweite des Betriebs-Admins: sie bearbeitet und lädt Mitarbeiter ein, nie Betriebs-Admins. Die Seite Betriebs-Admins steht der Person als Betreuung ohnehin offen.

**Einladung eines Betriebs-Admins durch die Betreuung (Entscheidung vom 16.12.2026):** Sie ist nur möglich, wenn es keinen **aktiven** Betriebs-Admin gibt, also keinen mit Rolle Betriebs-Admin, der aktiviert und nicht gelöscht ist. Ein Betriebs-Admin, der sich ausgesperrt hat, zählt als aktiv: sein Zugang kommt über „Zugang wiederherstellen“ zurück. Die Seite Betriebs-Admins zeigt den Knopf dann nicht, sondern einen erklärenden Satz; Formular und Einladung antworten mit der neutralen 404, und der Speicher prüft unter einer Sperre noch einmal. Beim Einlösen wird erneut geprüft: ist inzwischen ein Betriebs-Admin aktiv, wird nichts angelegt, die Person sieht eine Meldung, und die Einladung bleibt offen und verfällt nach 3 Stunden. Für den Hauptbetreuer auf der Betreiber-Instanz und für den Betriebs-Admin, der selbst weitere Betriebs-Admins einlädt, gilt die Einschränkung nicht. Eine Einladung mit erhöhter Rolle gilt beim Einlösen nur, solange ihr Absender sie noch ausstellen darf: eine gesperrte, abgelaufene oder übergebene Betreuer-Person und ein Betriebs-Admin, der es nicht mehr ist, machen sie hinfällig (es wird nichts angelegt). Zwei Einladungen, die gleichzeitig offen sind, lassen sich beide einlösen, bis der erste aktiviert ist; danach scheitert die zweite. Die Einladung eines entfernten Kontos gilt nie, gleich für welche Rolle. Offene Einladungen lassen sich [zurückziehen](benutzer.md#einladungen).

Jedes Recht setzt **Sitzung und aktiven zweiten Faktor** voraus, auch beim
Betreuer: „vollständige Rechte" heißt nicht „ohne Tor". Die Regeln stehen an
einer Stelle, in reinen Funktionen (`hatRecht`, `einladbareRollen`,
`darfEinladen` in `src/auth/berechtigung.ts`). Der Betreuer besteht jede
Rechtsprüfung, auch jede künftige, per Konstruktion — dort gibt es keinen Eintrag
je Recht, den man vergessen könnte. Ausnahmen (`NIE_FUER_BETREUER`): `betreuer_zugriff_freigeben` — ob der Betreuer Fachdaten sieht, entscheidet der Kunde — sowie `benutzer_sehen`, `benutzer_bearbeiten` und
`rollen_verwalten`. Für den Hauptbetreuer auf der Betreiber-Instanz gelten die Ausnahmen nicht (eine weitere Betreuer-Person hat sie auch dort); in der [Vertretung](betreuung.md#vertretung-auf-zeit) kommen
`benutzer_sehen`, `benutzer_bearbeiten` und `rollen_verwalten` auf Zeit zurück. Die Rechte eines Zugangs berechnet `rechteBerechnen` als Menge (`Zugang.rechte`); `hatRecht` liest sie. Die Rolle wird bei jeder Anfrage frisch aus
der Datenbank gelesen, eine Änderung wirkt also sofort, auch für laufende
Sitzungen.

**Wer wen einladen darf:**

| Einladender | darf einladen |
| --- | --- |
| `betreuer` | `betriebs_admin`, solange keiner aktiv ist (der Hauptbetreuer auf der Betreiber-Instanz immer, dazu `betrieb_mitarbeiter`) |
| `betriebs_admin` | `betrieb_mitarbeiter` und `betriebs_admin` (Entscheidung vom 16.12.2026; die Vertretung nur `betrieb_mitarbeiter`) |
| `betrieb_mitarbeiter` | niemanden; mit dem Recht `einladen` aus einer eigenen Rolle nur `betrieb_mitarbeiter` |

Die Rolle `betreuer` ist über das allgemeine Einladungsformular **nie einladbar** und bei keinem Konto
vergebbar — sonst könnte sich der Betriebs-Admin selbst befördern. Weitere Betreuer-Personen lädt nur der
Hauptbetreuer auf einer eigenen Seite ein ([Weitere Betreuer-Personen](../../betreuer/betreuung.md)). Das Einladungsformular bietet nur an, was der Einladende vergeben
darf; ein anderer Wert, auch ein von Hand manipulierter, wird wie fehlende
Berechtigung mit der neutralen 404 beantwortet.

## Eigene Rollen

![Verwaltung › System › Rollen mit „Ansehen als“](../../bilder/verwaltung-rollen-desktop.png)

Jedes Konto hat genau eine **Grundrolle** (die Spalte `rolle`) und beliebig viele **eigene Rollen**. Eine eigene Rolle ist
ein Bündel aus Rechten und Modulen, das die Grundrolle ergänzt, nie ersetzt. Sie entsteht unter Verwaltung › System ›
**Rollen** (Recht `rollen_verwalten`: der Betriebs-Admin; die Betreuung nur auf der Betreiber-Instanz und in der
[Vertretung](betreuung.md#vertretung-auf-zeit)) und wird auf der Seite eines Kontos unter Benutzer im
Abschnitt „Eigene Rollen" vergeben und entzogen (Recht `benutzer_bearbeiten`, nur an Konten mit niedrigerer Rolle, [frische
Anmeldung](anmeldung.md#bestätigung-direkt-in-der-aktion) wie bei jeder Kontoänderung).

**Einladen aus einer eigenen Rolle:** `einladen` lässt sich bündeln und wirkt auch bei einem Mitarbeiter. Er lädt nur
`betrieb_mitarbeiter` ein (`EINLADBAR_DURCH` in `src/auth/berechtigung.ts`); ein von Hand geschickter Wert `betriebs_admin` wird
abgewiesen. Ob eine Seite den Knopf, den Satz zum fehlenden Mailversand oder nichts zeigt, entscheidet `einladenStand`
(`src/auth/betriebs-admin-einladung.ts`), den Satz liefert `ohneEinladungsMailSatz`.

Ein Bündel enthält:

- **Kernrechte**, höchstens die des Betriebs-Admins und ohne `rohbefunde_sehen` (Rohbefunde gehen nur über den Koordinator
  an Kunden). Rechte der Betreuung wie `technik_sehen`, `update_beantragen` oder `betriebs_admins_betreuen` lassen sich nie
  bündeln, gleich wer die Rolle anlegt (`NICHT_BUENDELBAR`); ebenso wenig `betreuer_zugriff_freigeben`: die Freigabe der
  Fachdaten für die Betreuung bleibt bei den Betriebs-Admins.
- **Modul sehen** je Modul, nur für Module, die ein Betriebs-Admin sehen kann (Block nennt `betriebs_admin`); Module nur der
  Betreuung (Betrieb, Rohbefunde) lassen sich nie bündeln. Wer die Rolle hat, sieht das Modul auch ohne die Grundrolle im Block des Moduls (Navigation,
  Widget-Katalog, Modulseite).
- **Modulrechte** (`<modul>.<recht>`), die das Manifest deklariert, etwa „Ideen entscheiden". Sie wirken seit Cockpit 2.1: ein Menüeintrag, ein Widget, ein Ereignis oder ein Eingriff (etwa Entscheiden), der ein Modulrecht verlangt,
  steht nur Konten mit diesem Recht offen, und nur in Modulen, die das Konto sieht. Ohne eigene Rolle hat der Betriebs-Admin
  jedes Modulrecht, der Betreuer die der Betriebsmodule und der Fachmodule mit Freigabe „Lesen und entscheiden" (auch in der
  Vertretung), ein Mitarbeiter keines. Einem Mitarbeiter gibt man ein Modulrecht also über eine eigene Rolle; das Modul
  selbst sieht er weiter über die Grundrolle im Block oder über „Modul sehen".

**Keine Ausweitung der Rechte:** Ein Bündel enthält nur, was der Schnürende selbst hat: jedes Kernrecht aus seiner
Rechtemenge, jedes Modul aus dem, was er sehen darf. Vergeben darf eine Rolle nur, wer alle ihre Rechte und Module selbst
hat. Verstößt ein Formular dagegen, auch ein manipuliertes, antwortet die Seite mit `422` und schreibt nichts. Eine Rolle
mit Rechten, die man selbst nicht hat, lässt sich weder ändern noch löschen; das Formular erscheint dann nicht. Was nicht
(mehr) gewährt werden kann, gewährt nichts und blockiert nichts: Module, die nicht mehr aktiv oder nicht bündelbar sind
(samt ihren Modulrechten), und Kernrechte außerhalb der Obergrenze aus einer älteren Rolle. Die Rolle bleibt dann änderbar, löschbar
und vergebbar; beim nächsten Speichern fällt es weg.

**Der Betreuer bekommt nie eine eigene Rolle** (Trigger `konto_eigene_rolle_kein_betreuer` in der Datenbank, zusätzlich im
Code). Bei der Betreuer-Übergabe werden die offenen eigenen Rollen des Zielkontos vorher entzogen (Protokoll
`eigene_rolle_entzogen`); ein Trigger auf `user` verhindert die Beförderung zum Betreuer, solange noch eine offen ist. Ein
Betreuer erreicht Fachmodule nur über die Freigabe des Kunden (`betreuer_zugriff_freigeben`), nie über ein Bündel.

Gespeichert wird nur angehängt (Migration `0065`): `eigene_rolle`, `eigene_rolle_stand` (Name, Rechte, Module; die jüngste
Zeile gilt) und `konto_eigene_rolle` (Vergabe, einmal entziehbar). Löschen markiert nur; eine gelöschte Rolle und eine
entzogene Vergabe zählen für niemanden. Das Protokoll kennt `eigene_rolle_geaendert` (angelegt, geändert, gelöscht),
`eigene_rolle_vergeben` und `eigene_rolle_entzogen`, jeweils mit der Nummer der Rolle.

## Ansicht als Rolle

Wer das Recht `rollen_verwalten` hat (der Betriebs-Admin; die Betreuung nur auf der Betreiber-Instanz und in der Vertretung), sieht das Cockpit auf Wunsch so, wie eine Rolle es sieht:
unter Verwaltung › System › Rollen am Knopf **Ansehen als** je eigener Rolle und je Grundrolle. Ein Band mit „Ansicht als …"
und dem Knopf **Beenden** steht dann auf jeder Seite.

![Die Startseite in der Ansicht als Mitarbeiter, mit Band](../../bilder/admin-vorschau-desktop.png)

- **Nur lesend, höchstens eine Stunde.** Das Cookie `__Host-cockpit-vorschau` (signiert, an das Konto gebunden, `Secure`,
  `HttpOnly`, `SameSite=Lax`) hält das Ziel. Ein abgelaufenes, verändertes oder fremdes Cookie gilt nicht und wird gelöscht.
  Solange es gilt, antwortet **jede** Anfrage außer GET und HEAD mit `403` (im Browser die Seite „In dieser Ansicht lässt sich nichts
  ändern.“ mit „Ansicht beenden“, sonst JSON), noch bevor ein Handler läuft, auch an Seiten von Modulen
  und an `/benutzer/:id/…`; es wird nichts geschrieben. Ausgenommen sind nur `POST /vorschau/beenden`, `/abmelden` und Better
  Auth (`/api/auth/…`); Abmelden und Better Auth beenden die Ansicht dabei mit. Geprüft wird der rohe Pfad der Anfrage, ohne
  Normalisierung: ein Umweg wie `/api/auth/../x` gilt nie als Ausnahme. Auch Lesemarken (Chat, Meldungen, Postfächer) setzt die
  Ansicht nicht.
- **Nie mehr als die eigenen Rechte.** Die Ansicht zeigt die Rechte und Modulrechte der Rolle, geschnitten mit den eigenen, und Module nur,
  wenn die Person sie selbst sehen darf (Obergrenze `modulGrenze` in `modulZugriffErlaubt`, auch wenn die Rolle ein Modul nennt). Als Grundrolle wählbar ist höchstens die eigene Stufe; „Betreuer" ist nie ein Ziel.
- **Die Betreuung bleibt Betreuung.** Auch als Rolle mit Fachmodul sieht sie ein Fachmodul nur mit der Freigabe des Kunden
  (`betreuer_zugriff_freigeben`), in Navigation, Widgets, Modulseite und per direkter Adresse.
- Beginnen und Beenden schreiben keinen Protokolleintrag: die Ansicht ändert nichts und gibt nichts frei.

## Höchstens ein Betreuer, und er bleibt bestehen

Diese Regeln stehen in der Datenbank (Migration `0008_betreuer`), nicht nur im
Anwendungscode:

- **Nie zwei Hauptbetreuer.** Ein partieller Unique-Index (`user_hoechstens_ein_hauptbetreuer`, Migration `0066`)
  lässt keine zweite Zeile mit der Art `haupt` zu, weder bei `INSERT` noch bei `UPDATE`. Weitere Betreuer-Personen
  (Art `weitere`, mit Ablauf und Sperre) gibt es beliebig viele ([Weitere Betreuer-Personen](../../betreuer/betreuung.md)).
- **Ein aktivierter Hauptbetreuer** (`aktiviert_am` gesetzt, also mit eingerichtetem
  zweitem Faktor) lässt sich weder löschen noch herabstufen noch „deaktivieren"
  (Trigger `user_betreuer_bleibt_bestehen`), außer in der Übergabe. Ein Erststart-Konto, das nie
  aktiviert wurde, ist nicht geschützt: der 72-h-Verfall entfernt es weiter, sonst könnte ein
  abgebrochener Erststart die Instanz dauerhaft blockieren.
- **Ein Wechsel ist die Ausnahme und geschieht bewusst.** `betreuerUebergeben`
  (`src/auth/betreuer.ts`) läuft in **einer Transaktion**: der bisherige Betreuer wird
  `betrieb_mitarbeiter` (auf Wunsch `betriebs_admin`), das Zielkonto wird Betreuer. Das
  Zielkonto muss existieren, aktiviert sein und einen aktiven zweiten Faktor haben.
  Gleichzeitige Übergaben laufen nacheinander, und zu keinem Zeitpunkt sind zwei Betreuer
  sichtbar. Ausgelöst wird sie nicht in der Oberfläche, sondern per Server-Kommando
  (`betreuer-uebergeben`, [Server-Kommando](../../betreuer/befehle.md)).

Die Sperre ist ein Schutz gegen Versehen, keine Zugriffskontrolle: sie erkennt eine
Änderung, die ausdrücklich als Übergabe gekennzeichnet ist, an der transaktionslokalen
Einstellung `cockpit.betreuer_aenderung`. Wer SQL auf dieser Datenbank ausführen kann,
kann sie setzen; das ist gewollt, denn sie ist der eine, bewusste Handgriff für Wartung und
Wiederherstellung:

```sql
BEGIN;
SELECT set_config('cockpit.betreuer_aenderung', 'ja', true);
-- Änderung am Betreuer-Konto; danach muss genau ein Betreuer existieren
COMMIT;
```

Die Testaufräumung nutzt denselben Griff (`kontenLoeschen` in `test/hilfen.ts`); ein
einfaches `DELETE FROM cockpit."user"` scheitert bei einem aktivierten Betreuer mit Absicht.

Beim Einspielen der Migration auf eine Instanz **mit genau einem Konto und ohne
Betreuer** wird dieses Konto zum Betreuer. Bei mehreren Konten rät die Migration nichts
zusammen, die Rolle wird von Hand vergeben.
