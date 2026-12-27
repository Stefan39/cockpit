# Ereignisse auslösen und speichern

[Zurück zum Handbuch](../README.md) · [Modul-Manifest](../../modul-manifest.md)

Der Kern speichert jedes Ereignis, das er auslöst, und stellt es zu: Sicherheitsereignisse per Mail (fest), dazu über die
**Regeln** der Instanz an Kanäle (Mail, Slack, Telegram) und über die **persönlichen Wege** der Konten per Mail oder Push. Der
Kern löst seine elf Ereignisse selbst aus; Module lösen die Ereignisse ihres Manifests über die Agenten-API aus
(`POST /intern/ereignis`, seit Cockpit 2.1, Abschnitt „Modul-Ereignisse" unten). Die Seiten dazu: [Kanäle und Regeln](../admin/kanaele.md), [Mein Konto](../benutzer/mein-konto.md).

## Die elf Ereignisse des Kerns

| Schlüssel | Schwere | Ausgelöst von | Mail an |
| --- | --- | --- | --- |
| `kern.anmeldung-neu` | sicherheit | abgeschlossene Anmeldung (beide Faktoren), nie bei einer Sitzungserneuerung | das Konto |
| `kern.betreuer-neu` | sicherheit | eingelöste Einladung einer weiteren Betreuer-Person | alle Betriebs-Admins |
| `kern.faktor-geaendert` | sicherheit | Passkey oder Authenticator-App hinzugefügt oder entfernt, neue Ersatzcodes, Passwort geändert, zweiter Faktor unter Benutzer durch eine andere Person zurückgesetzt (`zurueckgesetzt`) | das Konto |
| `kern.admin-vertretung` | sicherheit | Vertretung erteilt oder beendet (`aktion`), Aktionen der Vertretung (`einladung`, `zuruecksetzen`, `email`), Zugang eines Betriebs-Admins wiederhergestellt (`wiederherstellung`, aus der Verwaltung oder durch `entsperren` am Server), Betriebs-Admin eingeladen, angelegt oder entfernt (`admin-eingeladen`, `admin-angelegt`, `admin-entfernt`) | erteilt und beendet: die Person und alle Betriebs-Admins; sonst alle Betriebs-Admins |
| `kern.agent-token-neu` | sicherheit | neues Token für die Agenten-API | alle Betriebs-Admins |
| `kern.update-verfuegbar` | info | Befund der Versions-Wache mit neuem Cockpit-Ziel, nur beim Wechsel des Ziels | niemand (nur Regeln und Wege) |
| `kern.update-fehlgeschlagen` | stoerung | ein Antrag der Art `cockpit-image` oder `modul` steht auf `fehlgeschlagen`, gemeldet über die Agenten-API oder `kern-update`; je Antrag einmal (`status/update-fehlschlag-melden.ts`, Minutentakt), nicht für Installationen und nicht für Fehlschläge älter als sieben Tage. Daten: `eingriff` (Nummer), `art`, nie der Grund | niemand (Glocke, Regeln und Wege) |
| `kern.modul-update` | achtung | neue Version eines Moduls aus einem Paket, je Modul und Version einmal (`status/modul-update-melden.ts`, Minutentakt; gefunden hat sie der Installer). Daten: `modul`, `version`, `installiert` als Kennung: Punkte als `_`, höchstens 40 Zeichen | niemand (Glocke, Regeln und Wege) |
| `kern.modul-code-gestoert` | stoerung | der Code eines installierten Moduls ist nicht geladen oder abgeschaltet, je Modul und Grund einmal, bis er wieder geladen war; ein Neustart mit demselben Grund meldet nichts. Das Abschalten nach Abstürzen meldet es je Stand (`stand.json`) einmal, auch wenn der Code dazwischen lud (`status/modul-code-melden.ts`, Minutentakt). Scheitert eine neue Version schon bei ihrer Installation, meldet es nichts: Der Grund steht am Antrag. Daten: `modul` als Kennung, `meldung` (Nummer in `cockpit.modul_code_meldung`), nie der Grund | niemand (Glocke, Regeln und Wege) |
| `kern.modul-miete` | achtung | Modul zur Miete: einmal, wenn ein Ende eingetragen ist, einmal sieben Tage vor dem Ruhen, einmal beim Ruhen; je Modul, Stufe und Datum einmal (`module/lizenz-melden.ts`, Minutentakt, `cockpit.modul_lizenz_meldung`). Daten: `modul`, `stand` (`endet`, `bald`, `ruht`), `am` (letzter bezahlter Tag bzw. Tag des Ruhens) | niemand (Glocke, Regeln und Wege) |
| `kern.freigabe-offen` | achtung | Meldung des Runners, die die Zahl offener Freigaben der Pipeline erhöht | niemand (nur Regeln und Wege) |

`update-verfuegbar`, `update-fehlgeschlagen` und `freigabe-offen` verlangen das Recht `technik_sehen`, `modul-update`, `modul-code-gestoert` und `modul-miete` das Recht `module_installieren` (`recht` in der Ereignisart): ein Konto ohne das Recht sieht sie unter „Mein Konto" nicht und bekommt sie auf keinem persönlichen Weg.

„Neue Person in der Betreuung" geht nur an die Betriebs-Admins: die Person hat die Einladung eben selbst eingelöst. Ohne
Mailversand (kein SMTP) werden Sicherheitsereignisse nur gespeichert. In der Glocke stehen dann wie sonst nur die des eigenen
Kontos (Abschnitt „Glocke"); „Neue Person in der Betreuung" und „neues Agenten-Token" zeigt nur das Protokoll.

**Gesperrte Konten bekommen nichts.** Gesperrt ist, wer aktiv war und keinen zweiten Faktor mehr hat (`nichtGesperrtSql` in
`src/auth/zweiter-faktor.ts`). Ein solches Konto bekommt weder Mail noch Push, geprüft beim Auslösen und noch einmal bei jedem
Zustellversuch. Eine Ausnahme: die Mail an das Konto selbst, dass sein zweiter Faktor zurückgesetzt wurde (`mailTrotzSperre`). Ausgelöst wird sie nur
vom Zurücksetzen unter Benutzer, nicht von der Seite Betriebs-Admins und nicht vom Befehl `entsperren`.
Kanäle der Instanz sind davon nicht berührt.

## Tabellen (Migrationen 0068 und 0069)

- `cockpit.ereignis`: `schluessel` (`<modul>.<kennung>`), `schwere`, `betrifft` (Konto, optional), `daten` (JSON-Objekt),
  `ausgeloest_am`. Nur anhängbar, nie gelöscht.
- `cockpit.ereignis_zustellung`: je Weg und Ziel eine Zeile mit `zustand` (`offen`, `zugestellt`, `fehlgeschlagen`),
  `versuche`, `naechster_versuch_am` und `letzter_fehler`. Nur diese vier Spalten sind änderbar, `zugestellt` ist endgültig.
  Bei `weg = 'mail'` und `'push'` ist `ziel` die **Konto-ID** (die Adresse wird erst bei der Zustellung gelesen), bei `weg = 'kanal'`
  die Nummer des Kanals. `versuche` sinkt nie, `fehlgeschlagen` ist endgültig; ein Ereignis legt je (Weg, Ziel) höchstens eine Zeile an.
- `cockpit.ereignis_kanal` (nicht `kanal`: das ist der Chat): `art` (`mail`, `slack`, `telegram`), `name`, `ziel` (Adresse oder
  Chat-ID), `geheimnis` (verschlüsselt, siehe [Geheimnisse](../betreuer/geheimnisse.md)); nie gelöscht, nur als entfernt markiert.
- `cockpit.ereignis_regel` (Ereignisart × Kanal, `aktiv`) und `cockpit.konto_weg` (Konto × Ereignisart × `mail`/`push`, `aktiv`):
  nur anhängbar, die jüngste Zeile je Paar gilt.

## Auslösen

```ts
import { ereignisAusloesen } from './ereignisse/ausloesen.js';
const id = await ereignisAusloesen(pool, { schluessel: 'kern.faktor-geaendert', betrifft: kontoId, daten: { art: 'totp_entfernt' } }, katalog);
```

- Gibt die Nummer zurück, oder `undefined`, wenn nichts gespeichert wurde: unbekannter Schlüssel (nicht im Katalog), ungültige
  Daten oder ein Fehler der Datenbank (steht im Log). Die Funktion wirft nie.
- `daten` hält nur Kennungen (Buchstaben, Ziffern, `_`, `-`, höchstens 40 Zeichen), Zahlen und Wahrheitswerte, nie Freitext,
  Adressen oder Geheimnisse; Zeitpunkte als Epoch-Sekunden. Es ist dieselbe Regel wie im Protokoll (`istKennung`). Einzige
  Ausnahme: `titel` eines **Modul**-Ereignisses (`datenGueltig(daten, true)`, `titelGueltig`): Text, 1–120 Zeichen, ohne
  Leerraum am Rand, ohne U+0000. Ein Kern-Ereignis mit `titel` wird abgelehnt.
- Ereignis und Zustellungen entstehen in **einer** Anweisung, also ganz oder gar nicht.
- Zustellungen entstehen beim Auslösen aus den Regeln und Wegen, nicht später: je Regel (jüngste Zeile je Ereignisart und Kanal,
  Kanal nicht entfernt) eine Zeile `kanal`; je eingeschaltetem Weg eines Kontos, das das Ereignis sehen darf (`recht`, Modul sichtbar,
  Sicherheitsereignisse nur das eigene), eine Zeile `mail` oder `push`. Die Mail eines Sicherheitsereignisses an das betroffene Konto ist
  fest und kein Weg. Option `mail: false` (kein SMTP) legt keine Mail-Zeilen und keine Zeilen für Mail-Kanäle an.
- Im Kern lösen die Stellen über `kernEreignisMelden` aus (`src/ereignisse/melden.ts`): speichern, Zustellungen anlegen und die
  Mail eines Sicherheitsereignisses sofort versuchen; alles andere stellt der Takt zu. Wiederherstellungslinks und Token-Mails der
  Adressänderung bleiben direkte Mails und tauchen in keiner dieser Tabellen auf.

## Modul-Ereignisse (`POST /intern/ereignis`)

Der Agent eines Moduls löst eine Ereignisart aus, die das Manifest seines **aktiven** Moduls unter `ereignisse[]` deklariert
(Route `src/intern/ereignis.ts`, Recht `modul_schreiben`; Beschreibung für Agenten in der [Agenten-API](../../agenten-api.md)).
Der Katalog kommt bei jeder Anfrage frisch aus der Registry (`ereignisArten(registryLesen(…))`): ein deaktiviertes Modul löst
nichts mehr aus. `kern.*` und die Schwere `sicherheit` werden abgelehnt, `betrifft` muss ein bestehendes, nicht gelöschtes Konto
sein. Danach läuft alles wie bei einem Kern-Ereignis: `ereignisAusloesen` legt die Zustellungen nach Regeln und Wegen an, der
Takt stellt sie zu. Mail-Zustellungen entstehen nur mit Mailversand.

**Persönliche Wege bei `betrifft`:** ein Modul-Ereignis mit `betrifft` richtet sich an genau dieses Konto. Nur dessen Wege (Mail,
Push) bekommen eine Zustellung, und nur, wenn es den Weg eingeschaltet hat und das Modul sieht — wie in der Glocke dieselbe Regel
`modulEreignisFuerKonto` (`src/ereignisse/regeln.ts`), das Recht der Ereignisart gilt hier nicht (`wegErlaubt`, beim Anlegen und
noch einmal bei der Zustellung). Andere Konten bekommen es nicht, auch wenn sie denselben Weg gewählt haben. Die Regeln der
Instanz (Kanäle) gelten unverändert. Für die Ereignisse des Kerns ändert sich nichts.

**Glocke:** Modul-Ereignisse der Schwere `achtung` und `stoerung` erscheinen 7 Tage lang in der Glocke (unter den
Meldungen, Herkunft der Name des Moduls, Link auf die Modulseite) und auf der Übersicht „Benachrichtigungen" (Quelle `modul`,
Art „Meldung"), beide über `modulGlockeLesen` (`src/ereignisse/glocke.ts`). `info` erscheint nie in der Glocke, nur in Kanälen
und auf persönlichen Wegen. Wer was sieht, prüft der Code mit dem Zugang des Kontos, nicht die Abfrage — mit
`modulEreignisFuerKonto`, derselben Regel wie für die persönlichen Wege:

- mit `betrifft`: nur dieses Konto, und nur solange es das Modul sieht (das Recht der Ereignisart gilt hier nicht: das Ereignis
  richtet sich ausdrücklich an die Person);
- ohne `betrifft`: jedes Konto, für das `ereignisSichtbar` gilt (Modul sichtbar, und das Recht, wenn die Ereignisart eines nennt).

Die Registry für diese Prüfung kommt auf einer Seite aus `registryJeAnfrage` (Navigation, Glocke und das Panel der Glocke lesen
sie je Anfrage einmal), im Push-Lauf aus dem einen Stand des Laufs. Die Abfrage (`modulGlockenEreignisseLesen`) liest höchstens 50 (Glocke) bzw. 200 (Übersicht) Kandidaten über den Teilindex
`ereignis_glocke_modul` (Migration 0083). Ungelesen heißt wie bei den Sicherheitsereignissen: neuer als der Lesestand der
Meldungen. Der Text ist `name` der Ereignisart, mit `daten.titel` als „Neue Idee: Dark Mode"; die Vorlagen maskieren ihn.
**Kanäle, Mails der Wege und Push nennen den Titel nie** — sie tragen wie bisher nur Name, eine feste Zeile und einen Link
(keine Fachdaten nach außen).

## Zustellung (`src/ereignisse/zustellung.ts`)

Zwei Auslöser, eine Logik: der sofortige Versuch nach dem Auslösen (`ereignisZustellen`, nur die Sicherheitsmail dieses Ereignisses) und der
Takt alle 30 Sekunden (`zustellungLaufen`, alles Fällige). Der Text kommt bei Sicherheitsmails aus den Daten des Ereignisses
(`ereignis-mail.ts`, Namen maskiert), sonst ist er für alle Wege derselbe: der Name des Ereignisses, ein fester Satz je Schwere und ein Link
(`/sicherheit` bzw. `/benachrichtigungen`), nie Fachdaten. Der Push trägt nur den Namen. Vor dem Namen eines Modul-Ereignisses steht
dabei der Name des Moduls (`ereignisAnzeigeName`); die Glocke nennt das Modul als Herkunft und lässt den Namen, wie er ist.

**Eine Zeile, ein Zusteller.** Beide Auslöser beanspruchen ihre Zeilen vorher atomar (`UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`):
`versuche` steigt, `naechster_versuch_am` wird auf jetzt + 120 Sekunden gesetzt (die Frist, in der die Zeile dem Beanspruchenden gehört). Den Ausgang
hält ein `UPDATE … WHERE zustand = 'offen' AND versuche = <beanspruchter Versuch>` fest. Zwei Läufer liefern eine Zeile also nie doppelt aus; bricht ein
Prozess mitten im Versuch ab, nimmt nach der Frist ein anderer die Zeile (mindestens einmal, nie öfter als `ZUSTELL_VERSUCHE`). Zeilen, die ihre
Versuche verbraucht haben und deren Frist verstrichen ist, werden `fehlgeschlagen` (`abgebrochen`).

| Ausgang | Zeile danach |
| --- | --- |
| Versand gelungen | `zugestellt` |
| Endgültiger Fehler: `kein-ziel` (Konto weg oder gesperrt), `kanal-geloescht`, `kein-schluessel`, `nicht-sichtbar`, `kein-inhalt`, `push-aus`, `kein-geraet`, `kein-versand`, Slack/Telegram `401`, `403`, `404` | `fehlgeschlagen`, der Code |
| Vorläufiger Fehler (`versand-fehler`, `push-fehler`, `zeitlimit`, `slack-500` …), Versuch 1 | `offen`, nächster Versuch in 1 Minute |
| Vorläufiger Fehler, Versuch 2 | `offen`, nächster Versuch in 5 Minuten |
| Vorläufiger Fehler, Versuch 3 (`ZUSTELL_VERSUCHE`) | `fehlgeschlagen`, der Code |

`letzter_fehler` ist ein kurzer Code (die Datenbank erlaubt nur `[a-z0-9-]{1,40}`): Art plus HTTP-Status oder ein fester Name, nie ein Text des
Transports, nie eine URL, ein Token oder eine Adresse. Beim Telegram-Token, der in der Adresse steht, fängt `kanaele.ts` jeden Fehler ab und
wirft einen `ZustellFehler`, dessen Meldung der Code ist und der keine `cause` trägt. Eine gescheiterte Zustellung macht die Handlung nie
rückgängig, und ein Kanal, der ausfällt, hält die anderen nicht auf. Die Sichtbarkeit einer persönlichen Zustellung wird bei der Zustellung noch einmal
geprüft (`nicht-sichtbar`).

## Glocke

Sicherheitsereignisse des **eigenen** Kontos (`betrifft`) stehen in der Glocke unter den Meldungen (Quelle `kern`, Herkunft
„Sicherheit"): neue Anmeldung, geänderter Faktor, Vertretung erteilt oder beendet. Ungelesen heißt neuer als der Lesestand der
Meldungen (`posteingang_stand`, Quelle `meldungen`); „Alle als gelesen" und die Seite Meldungen rücken ihn vor. In der Ansicht
als Rolle wird nichts geschrieben. `update-verfuegbar` und `freigabe-offen` stehen nicht in der Glocke. Modul-Ereignisse der
Schwere `achtung` und `stoerung` stehen 7 Tage dort (Abschnitt „Modul-Ereignisse"), ebenso `modul-update`,
`modul-miete` und `modul-code-gestoert` bei Konten mit dem Recht `module_installieren` (Herkunft „Betrieb", Link auf Verwaltung → Updates, Reiter Module,
bzw. auf Verwaltung → Module). `modul-code-gestoert` steht dort nur, solange das gemeldete
Paket aktiv ist, seine jüngste Meldung denselben Grund nennt und kein späterer Start den Code geladen hat.
