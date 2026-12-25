# Modulcode: Laufzeit und Kern-API

Ein Modul mit `code` ([Manifest](modul-manifest.md#module-mit-code)) bringt eigene Seiten unter `/module/<kennung>/seiten` mit und
bekommt dafür eine kleine Kern-API (`code.api: 1`). Der Installer legt den Code ab und schaltet ihn um
([Installation und Rücknahme](#installation-und-rücknahme)), das Cockpit lädt ihn beim Start.

## Einstieg

Die Typen und `modul()` kommen aus `@stefan39/cockpit/modul-api`. Zur Laufzeit findet ein Modul das Paket des Kerns nicht: es
bündelt `modul()` mit.

**Ein Modul ist vollständig gebündelt:** Sein Code importiert nur `node:`-Module und eigene Dateien über relative Pfade innerhalb des
Pakets. Einen Import wie `import 'x'` und die nächste `package.json` sucht Node auch oberhalb des Paketordners, also außerhalb dessen,
was das Cockpit geprüft hat.

```ts
import { modul } from '@stefan39/cockpit/modul-api';

export default modul({
  routen: [
    {
      methode: 'GET',
      pfad: '/',
      bearbeiten: async (_anfrage, kern) => {
        const { rows } = await kern.db.query('SELECT id, titel FROM lager.vorschlag ORDER BY id');
        return { art: 'seite', titel: 'Vorschläge', ansicht: 'liste', daten: { zeilen: rows } };
      },
    },
    { methode: 'POST', pfad: '/:id/annehmen', recht: 'pflegen', bearbeiten: async () => ({ art: 'weiter', pfad: '/' }) },
  ],
});
```

## Routen

| Feld | Regel |
| --- | --- |
| `methode` | `GET` oder `POST` |
| `pfad` | ab `/module/<kennung>/seiten`: `/`, feste Teile aus `a-z`, `0-9`, `_`, `-` und Parameter wie `:id`, ohne Schrägstrich am Ende |
| `recht` | ein Recht aus `rechte` des Manifests; bei `POST` Pflicht |
| `bearbeiten` | `(anfrage, kern) => Promise<ModulAntwort>` |

Dieselbe Methode mit derselben Pfadform (`/:id` und `/:nummer`) gibt es nur einmal. `*`, `..`, `//`, kodierte Zeichen,
`/intern`, `/pipeline` und alles außerhalb von `seiten` sind nicht möglich. Verstößt eine Route, wird das ganze Modul mit Grund
abgewiesen (`routenLesen`); die übrigen starten. Jede Eigenschaft einer Route wird einmal beim Laden gelesen. Eine Zeile der Listen-View mit der `id` `seiten` hat bei einem solchen Modul
keine erreichbare Detailseite.

## Was der Kern vor jedem Aufruf prüft

1. Sitzung und zweiter Faktor.
2. Genau das geladene Paket ist aktiv (Registry je Anfrage, Vergleich der Inhaltssumme).
3. Der Zugang sieht das Modul; der Betreuer nur mit Freigabe, zum Senden (`POST`) mit „Lesen und entscheiden“.
4. Das Recht der Route.
5. Bei `POST`: die Herkunft und die signierte Bestätigung.

Ohne Zugriff kommt dieselbe neutrale 404 wie sonst; fremde Herkunft und eine fehlende oder abgelaufene Bestätigung ergeben eine
Hinweisseite (403). Der Handler läuft erst, wenn alles passt.

## Anfrage und Antwort

`anfrage` enthält `parameter`, `abfrage`, `formular` (bei `GET` leer) und `konto` (`id`, `name`), alle Werte als Text; bei
wiederholten Feldern gilt der letzte. Kopfzeilen, Cookies und Sitzung stehen nicht darin.

| Antwort | Wirkung |
| --- | --- |
| `{ art: 'seite', titel, ansicht, daten? }` | die Vorlage `ansicht` im Rahmen des Cockpits |
| `{ art: 'weiter', pfad }` | `303` auf eine eigene `GET`-Seite, etwa `/` oder `/12?hinweis=ok` |
| `{ art: 'nicht-gefunden' }` | die neutrale 404 |

Ein leerer Parameter (`/x/` bei `/x/:id`) ergibt die neutrale 404. Wirft der Handler, dauern Handler und Vorlage zusammen länger als
10 Sekunden oder ist die Antwort ungültig, zeigt das Cockpit eine Fehlerseite (500). Im
Log stehen Modul, Route und die Art des Fehlers, nie sein Text. Ein spätes Ergebnis verfällt; was der Handler bis dahin
geschrieben hat, bleibt.

## Ansichten

Eta-Vorlagen aus `code.ansichten`; der Name (etwa `liste` oder `teile/zeile`) darf den Ordner nicht verlassen. `<%= %>` maskiert.
Die Werte aus `daten` liegen auf `it`, dazu:

- `it.pfad('/neu')`: der volle Pfad.
- `it.formular('/neu')`: die versteckten Felder der Bestätigung für ein Formular an diesen Pfad (ohne Angabe: an die aktuelle
  Seite). Ausgegeben mit `<%~ %>`. Sie gilt zehn Minuten, für dieses Konto und genau diesen Pfad samt Parameterwerten. Die
  Feldnamen beginnen mit `cockpit_`; der Handler sieht sie nicht.

```eta
<form method="post" action="<%= it.pfad('/7/annehmen') %>">
  <%~ it.formular('/7/annehmen') %>
  <button type="submit" class="knopf knopf-primaer">Annehmen</button>
</form>
```

Die Seiten behalten die Content-Security-Policy des Cockpits: keine Skripte des Moduls, keine Inline-Stile. `code.stil` liefert
der Kern unter `/module/<kennung>/seiten/stil.css` aus und bindet es auf den Seiten des Moduls ein.

## Kern-API

| Aufruf | Bedeutung |
| --- | --- |
| `db.query(sql, werte?)` | nur mit `ansicht` ([ohne ansicht](#module-ohne-ansicht) fehlt `db`); auf dem Pool des Moduls mit der Rolle `<schema>_code`: höchstens 3 Verbindungen; auf eine Verbindung und je Abfrage wird höchstens 10 Sekunden gewartet |
| `db.transaktion(arbeit)` | eine Transaktion von höchstens 10 Sekunden; wirft `arbeit`, wird sie zurückgenommen. Fängt `arbeit` einen Abfragefehler selbst ab, wirft `transaktion`, denn gespeichert ist nichts. Nach dem Ende nimmt ihr `db` nichts mehr an. Trifft die Frist oder ein Verbindungsverlust das Speichern selbst (`COMMIT`), sagt der Fehler, dass das Ergebnis nicht bekannt ist: erst prüfen, ob gespeichert wurde, dann wiederholen |
| `einstellungen()` | die eigenen Werte samt Standardwerten und Secrets; Ungesetztes fehlt. Ohne `COCKPIT_SCHLUESSEL` gilt ein Secret als nicht gesetzt |
| `ereignis(kennung, daten)` | eine Art aus `ereignisse`; für `daten` gilt dasselbe wie bei `POST /intern/ereignis` |
| `protokoll(text)` | ein Eintrag `modul_meldung`: eine Zeile bis 200 Zeichen; Modul und Konto setzt der Kern |
| `pipeline` | nur mit `code.liest: [pipeline]`: [Lesefunktionen der Pipeline](#lesefunktionen-der-pipeline) |

Den Pool des Kerns, die Sitzung, die Umgebung, die Anwendung und die Passwörter anderer Module gibt die Kern-API nicht heraus. **Eine
Sandbox ist das nicht:** Modulcode läuft im Prozess des Cockpits und könnte sie dort trotzdem lesen, auch `DATABASE_URL` und
`zugaenge.json`. Die Rolle `<schema>_code` schützt vor Versehen, nicht vor böswilligem Code. Eine gültige Signatur oder ein Eintrag in
`COCKPIT_FREMDER_CODE` heißt deshalb: volles Vertrauen in den Herausgeber.

Ein Secret, das `einstellungen()` geliefert hat, nehmen `ereignis` und `protokoll` nicht an. Das Protokoll wird nie geändert oder
gelöscht: keine personenbezogenen Daten und nichts Vertrauliches hineinschreiben.

## Laden und Aufseher

Der Code liegt im Modulverzeichnis (`COCKPIT_MODULVERZEICHNIS`, in den Vorlagen das Volume `/module`). Nur der Installer schreibt
hinein, das Cockpit hängt es nur lesend ein:

| Datei | Inhalt |
| --- | --- |
| `stand.json` | `nummer` (eine UUID je Umschalten) und `module` (`kennung`, `version`, `inhaltSumme`; mit `grund`, wenn der Installer den Code nicht ablegen konnte: dann lädt das Cockpit ihn nicht und meldet diesen Grund) |
| `zugaenge.json` | je Kennung `rolle` und `passwort` von `<schema>_code`, Modus 0600 |
| `<kennung>/<inhaltSumme>/…` | der entpackte Inhalt des Pakets |

Beim Start prüft das Cockpit für jedes Modul des Stands selbst, bevor dessen erste Zeile läuft:

1. Der Ordner enthält nur Dateien und Ordner, keine Verknüpfungen, und die Summe über alle Dateien ist `inhaltSumme`.
2. Das Manifest nennt dieselbe Kennung und Version, und `kern` passt zu diesem Cockpit.
3. Die Signatur gilt oder der Server erlaubt die Quelle ([Wer Code mitbringen darf](modul-manifest.md#wer-code-mitbringen-darf)).
4. `zugaenge.json` ist lesbar und nennt einen Zugang für genau die Rolle `<schema>_code`.

Dann meldet es sich einmal als `<schema>_code` an. Lehnt die Datenbank das ab (SQLSTATE-Klasse 28), lädt es das Modul nicht und meldet
`grund_art` = `anmeldung`; ist sie nur nicht erreichbar, geht es weiter. Nennt sie eine andere Rolle als `<schema>_code`, lädt es das Modul
ebenfalls nicht, mit eigenem Grund und ohne neues Passwort. `user` und `password` als Parameter in `DATABASE_URL` gelten für Module nicht.
Eine Adresse ohne Rechner vor dem Namen der Datenbank (`postgres:///…?host=…`, `socket:/…`) nimmt die Rolle des Moduls nicht an: Dann lädt es
nicht. Dieselbe Prüfung der Rolle läuft auf jeder neuen Verbindung von `db`; mit einer anderen Rolle scheitert die Abfrage. Danach lädt es `code.einstieg`, höchstens 10 Sekunden je Modul. Scheitert etwas, fehlt nur dieses Modul; die übrigen und das Cockpit
starten. Der Grund steht im Log (`Modulcode nicht geladen`) und in `cockpit.modul_code_meldung`: je Start eine Zeile je Modul
(`geladen` oder `gescheitert` mit Grund) und eine mit `kennung` NULL, sobald das Cockpit lauscht. Ein unlesbarer Stand zählt als leer.

**Der Aufseher.** Mit `COCKPIT_MODULVERZEICHNIS` startet das Cockpit als zwei Prozesse: Der Aufseher startet denselben Einstieg als
Kind, liest nur `stand.json`, hat keine Datenbankverbindung und lädt keinen Modulcode. Ohne die Variable gibt es ihn nicht.

Er lädt auch den Kern nicht: `dist/server/index.js` importiert statisch nur, was er braucht, und holt den Kern (`dist/server/aufbau.js`)
erst im Kind, ohne Modulverzeichnis im selben Prozess. So kostet er im Leerlauf rund 12 MiB zusätzlich (gemessen 25.12.2026, vorher rund 56).

| Anlass | Was er tut |
| --- | --- |
| neue `nummer` in `stand.json` | geordneter Neustart des Kindes, binnen etwa 2 Sekunden erkannt |
| kein Lebenszeichen seit 30 Sekunden (Endlosschleife) | sofort `SIGKILL`, denn ein blockierter Prozess hört kein `SIGTERM`; zählt wie ein Absturz |
| nach 90 Sekunden nicht bereit (gerechnet ab dem Start und neu ab jedem Modul) | geordnet beenden, nach 10 Sekunden `SIGKILL`; zählt wie ein Absturz |
| Ende, bevor das erste Modul geladen wurde, auch ohne installierte Module oder mit `COCKPIT_CODE_AUS=ja` (etwa Datenbank weg, Exit 3: das Schema passt nicht) | kein Absturz: er endet mit demselben Exit-Code, und Docker startet den Container neu, wie ohne Aufseher |
| Absturz: jedes unerwartete Ende danach, auch mit Exit 3 | Neustart nach 1 Sekunde, beim zweiten Mal nach 3 |
| dritter Absturz in fünf Minuten | Neustart mit `COCKPIT_CODE_AUS=ja`, bis `stand.json` eine neue Nummer trägt oder der Container neu startet |
| das Kind startet danach auch ohne Modulcode nicht | er endet mit dessen Exit-Code, Docker startet den Container neu |
| `stand.json` nicht lesbar | das laufende Cockpit bleibt; gezählte Abstürze und ein abgeschalteter Code bleiben auch |
| `SIGTERM`, `SIGINT` | weitergeben: das Kind nimmt nichts mehr an, trennt nach 3 Sekunden offene Verbindungen und endet; nach 10 Sekunden `SIGKILL` |

Sind Module geladen, beendet eine vergessene Ablehnung (`unhandledRejection`) das Cockpit nicht, eine unbehandelte Ausnahme schon. Im
Log stehen von beiden die Art und höchstens zehn Stellen des Aufrufstapels (Datei, Zeile, Spalte), nie der Text und nie Namen von Funktionen.

Die Compose-Vorlagen geben dem Cockpit `stop_grace_period: 20s`, mehr als die 10 Sekunden des Aufsehers. Ohne die Zeile wartet Docker
selbst nur 10 Sekunden und beendet dann beide.

## Module ohne `ansicht`

Für ein Modul [ohne `ansicht`](modul-manifest.md#module-ohne-ansicht) entfällt alles, was die Datenbank des Moduls betrifft:

- Beim Laden entfallen Schritt 4 und die Anmeldung; `zugaenge.json` nennt es nicht, und `kern.db` gibt es nicht.
- Die Installation legt den Code ab, schaltet um und trägt das Modul ein (Schritte 2, 4, 5 und 6 ohne Views). Eine Rücknahme stellt
  den vorigen Code wieder ein; Migrationen, die bleiben könnten, gibt es nicht.
- In der Registry hat es keinen Block und kein View-Schema; als Paket installiert ist es wie jedes andere an der `paket_version` zu
  erkennen. Abgleich, aufgehobene Pakete und Miete gelten unverändert.
- Es braucht eine Route `GET /`, sonst lädt sein Code nicht. Ist der Code nicht geladen oder aktiv ein anderes Paket als das
  geladene, antwortet `/module/<kennung>/seiten` allen, die das Modul sehen, mit `503` „Sein Code ist nicht geladen“.
- Nimmt der Kern sein Manifest nicht an, fehlt nur dieses Modul; Verwaltung → Module nennt es.
- Ruht es, sind seine Seiten gesperrt; „Zurück“ führt zur Liste der Module. Die Warnung davor steht auf seinen Seiten.

## Lesefunktionen der Pipeline

Ab Cockpit 2.13 gilt: Mit `code: { liest: [pipeline] }` im Manifest hat `kern` zusätzlich `pipeline`, die Entwicklungs-Pipeline rein lesend; ohne die
Angabe fehlt es ganz. Die Prüfseite sagt: „Dieses Modul liest die Daten der Entwicklungs-Pipeline.“ Die Typen stehen in
`@stefan39/cockpit/modul-api` (`PipelineLesen`).

| Funktion | Ergebnis | Grenzen der Eingaben |
| --- | --- | --- |
| `jobs({ status?, anzahl?, ab? })` | Jobs, neueste zuerst, mit `letzteMeldung` (Art des jüngsten Ereignisses) | `status` einer der fünf Werte; `anzahl` 1 bis 10 000, ohne sie 100; `ab` 0 bis 1 000 000 |
| `anzahl({ status? })` | wie viele Jobs es gibt, ohne Grenze | `status` wie oben |
| `job(id)` | der Job mit seinen Ereignissen, sonst `undefined` | eine UUID; alles andere findet nichts |
| `freigaben()` | offene Freigaben, älteste zuerst | |
| `anbieter()` | Zustand je Anbieter | |
| `verbrauch({ von, bis })` | je Ticket, Werkzeug und Modell, dazu `gesamt`; reale Kosten nur bei Abrechnung über die API | zwei `Date`, ab `von` bis vor `bis`, höchstens 400 Tage |
| `tickets({ freigabeMin, eskalationMin })` | Kalkulation je Ticket | zwei ganze Zahlen von 0 bis 240 |
| `usdJeEur()` | der jüngste Wechselkurs, sonst `null` | |

- **Recht.** Jeder Aufruf prüft, ob das Konto der laufenden Anfrage `technik_sehen` hat (Betreuung und Betreiber). Ohne das Recht
  wirft er, und die Seite endet in der neutralen 404, auch wenn der Code den Fehler abfängt. `code.rollen` und die Freigabe an den
  Betreuer gelten davor wie sonst: Wer das Modul nicht sieht, ruft nichts auf.
- **Nur während der Anfrage.** Außerhalb eines Handlers, etwa aus einem Zeitgeber oder mit einem aufbewahrten `kern.pipeline`
  nach der Antwort, wirft jeder Aufruf.
- **Kein Weg zur Datenbank.** Der Code bekommt nur die Ergebnisse.
- **Nicht über Anfragen hinweg zwischenspeichern.** Das Recht prüft der Kern beim Lesen, nicht beim Anzeigen: Was ein Modul in
  einer Variablen aufbewahrt und in einer späteren Anfrage ausgibt, sieht auch, wer `technik_sehen` nicht hat.

Ein Job ist schmal: `id`, `ticketKey`, `repo`, `kind`, `status`, `attempt`, `maxAttempts`, `leaseUntil`, `createdAt`,
`updatedAt` und `titel` (`payload.titel`, wenn es Text ist, höchstens 300 Zeichen). `payload`, `result` und den Lease-Inhaber
gibt es nicht. Ein Ereignis hat `runner`, `ts`, `type` und `data`. `titel`, `runner` und `data` sind die Angaben, die Koordinator
und Runner gemeldet haben: Fremdtext, in Vorlagen maskiert ausgeben.

Ohne `anzahl` liefert `jobs` nur die neuesten 100. Wer alle eines Status braucht, nennt `anzahl` (höchstens 10 000 je Aufruf,
weiter mit `ab`). Den ältesten eines Status liefert `jobs({ status, anzahl: 1, ab: (await anzahl({ status })) - 1 })`, sofern es
einen gibt.

## Was die Oberfläche zeigt

| Ort | Anzeige |
| --- | --- |
| Prüfseite | der Satz zum eigenen Code, nach dem Befund des Installers (`modul_pruefung.schritte`, `fremd`), nie nach dem Formular; bei fremder Quelle nur mit Häkchen, auf dem Server geprüft, bevor ein Antrag entsteht |
| Verwaltung → Module | je Modul „Code läuft“, „Code nicht geladen: …“ oder „Code abgeschaltet“ (`module/code/zustand.ts`): was dieser Start aus seinem Stand geladen und gemeldet hat, verglichen mit der Inhaltssumme des installierten Pakets. Der Grund ist Fremdtext, gekürzt und maskiert |
| dieselbe Seite, nur mit `technik_sehen` | „Module mit Code: bereit“, wenn der Installer einen Stand geschrieben und ein lauschendes Cockpit dessen Nummer gemeldet hat |
| Navigation | keine Menüeinträge eines Moduls mit `code`, dessen installiertes Paket nicht geladen ist |
| Glocke, Kanäle | `kern.modul-code-gestoert` ([Ereignisse](handbuch/entwickler/ereignisse.md)) |

Fremder Code kommt nur über die Prüfseite auf die Instanz: Auch „Update prüfen“ führt dorthin. Der Update-Planer (Freigabemodus
„Automatisch“) stellt nie einen Antrag für ein Paket.

## Installation und Rücknahme

Ein Paket mit `code` nimmt der Installer nur an, wenn er ein beschreibbares Modulverzeichnis hat
([Einrichten](handbuch/betreuer/ersteinrichtung.md#volume-für-module-mit-code)). Ein Lauf geht so:

1. Paket prüfen, Migrationen, `sql/rechte.sql`, Rechte der Rolle `<schema>_code` prüfen.
2. Code in `<kennung>/<inhaltSumme>/` ablegen, erst unter der Endung `.neu`.
3. Zugang anlegen, falls `zugaenge.json` keinen nennt. Ein vorhandenes Passwort bleibt bei Updates gültig.
4. `stand.json` umschalten: Der Aufseher startet das Cockpit neu.
5. Auf die Meldung des Cockpits zu genau dieser `nummer` warten, höchstens 2 Minuten: Modul geladen, Cockpit lauscht, und in den 45 Sekunden
   danach kein zweiter Start. Lehnt die Datenbank die Anmeldung des Moduls ab, bekommt es einmal ein neues Passwort, und Schritt 4 beginnt
   noch einmal.
6. Views ersetzen, Modul eintragen, Paket aufheben ([Aufgehobene Pakete](#aufgehobene-pakete)), Antrag erledigt.

**Was das für ein Modul heißt:** Bis zum Umschalten merkt das laufende Cockpit nichts. Der bisherige Code arbeitet also schon mit den
neuen Migrationen, und neuer Code lädt, während noch die alten Views gelten. Migrationen müssen deshalb zum vorigen Code passen, und
beim Laden darf sich Code nicht auf die neuen Views verlassen. Die Seiten des Moduls antworten erst wieder, wenn es eingetragen ist.

**Scheitert etwas nach dem Umschalten** (das Modul lädt nicht, das Cockpit meldet sich nicht oder startet mehr als einmal, die Views
passen nicht), schaltet der Installer auf den vorigen Stand zurück und wartet, bis das Cockpit damit läuft. Erst dann endet der Antrag,
mit dem Grund. Code und Manifest sind die alten; die Migrationen bleiben eingespielt, ein erneuerter Zugang bleibt erneuert. Bestätigt das
Cockpit auch den vorigen Stand nicht, steht das im Antrag. Scheitert erst die Prüfung nach dem Wechsel der Views oder das Eintragen, sind
**die Views schon die neuen**: Der Installer stellt die alten nicht wieder her, der Antrag bittet darum, die vorige Version neu zu installieren.
Das weiß auch ein späterer Lauf: Jede View trägt am Ende ihres Kommentars `cockpit-paket: <inhaltSumme>`, gesetzt in derselben Transaktion.
Views von vor diesem Vermerk zählen als die alten. Bricht der Installer selbst ab, setzt der
nächste den Lauf fort; keine Migration läuft zweimal, das Cockpit startet dabei noch einmal neu.

**Lässt ein Update `code` weg**, nimmt der Installer das Modul aus `stand.json`, und erst wenn das neue Paket eingetragen ist, streicht er den
Zugang und sperrt `<schema>_code` (keine Anmeldung, kein Passwort, keine offene Sitzung). Bei einem eigenen Repo braucht auch dieses Update
eine gültige Signatur ([Wer Code mitbringen darf](modul-manifest.md#wer-code-mitbringen-darf)); die Prüfseite sagt, dass das Modul keinen Code
mehr mitbringt.

**Alte Ordner:** Nach dem Eintrag bleiben nur der Ordner des neuen und der des vorigen Pakets. Gelöscht werden nur Ordner dieses Moduls, die
genau wie eine Prüfsumme heißen (auch mit `.neu`), nie über Verknüpfungen und nie, was `stand.json` nennt. Scheitert das, steht es nur im
Log, und die nächste Installation einer anderen Version räumt mit auf.

Hat der Installer in dem Moment kein Modulverzeichnis, bleibt `<schema>_code` offen, bis er wieder eines hat; dann schließt der Abgleich sie.

**Was die Beobachtung nicht unterscheidet:** Der Installer zählt Starts, nicht ihre Ursache.

- Beendet ein anderes Modul in diesen 45 Sekunden das Cockpit, scheitert auch diese Installation.
- Dasselbe gilt, wenn jemand den Container des Cockpits von Hand neu startet. Danach einfach neu beantragen.
- Einen Hänger bemerkt der Aufseher nach 30 Sekunden, und nach etwa 33 meldet sich der zweite Start. Hängt der Code erst später als etwa
  10 Sekunden nach dem Start, gilt die Installation als gelungen; der Aufseher startet dann neu und schaltet nach drei Abstürzen den Code ab.

### Abgleich

Welche Module Code haben, sagt `cockpit.modul`; das Volume ist nur ein Zwischenspeicher. Zu Beginn, alle 5 Minuten und nach jedem gescheiterten
Antrag vergleicht der Installer beides. Umgeschaltet, also neu gestartet, wird nur bei einem Unterschied:

| Befund | Was er tut |
| --- | --- |
| `stand.json` fehlt | aus der Registry neu schreiben, ohne Module mit Code als leeren Stand; beginnt gerade eine Installation, vorher. Auch der erste leere Stand startet das Cockpit einmal neu |
| `stand.json` oder `zugaenge.json` beschädigt | aus der Registry neu aufbauen; für die Zugänge gibt es neue Passwörter |
| der Ordner eines Moduls fehlt oder sein Inhalt stimmt nicht | zuerst das [aufgehobene Paket](#aufgehobene-pakete) ablegen; gibt es keins oder besteht es die Prüfung nicht, das Paket vom eingetragenen Repo und Tag holen und ablegen, wenn seine Summe die eingetragene ist und die Quelle hier noch Code mitbringen darf; sonst steht der Grund in `stand.json`. Auch Kennung, Version und Quelle im Manifest müssen der Registry gleichen. Den nächsten Versuch macht er nach 15 Minuten, wenn GitHub oder das Verzeichnis gerade nicht konnte, nach 6 Stunden, wenn Inhalt, Quelle oder Erlaubnis nicht passen; ein neuer Antrag für das Modul oder ein Neustart des Installers hebt die Pause auf. Die Pause gilt nur für die Quelle, nicht für das aufgehobene Paket |
| der Ordner stimmt, aber zu einem unterschriebenen Paket ist keins aufgehoben (installiert vor Cockpit 2.13) oder das aufgehobene besteht die Prüfung nicht (geprüft einmal je Start des Installers) | das Paket aus der Quelle holen und aufheben. Geht das nicht, bleibt das Modul, wie es ist; der nächste Versuch folgt nach 15 Minuten oder 6 Stunden, ohne Zugangserneuerung und Wiederherstellung aufzuhalten |
| die Datenbank lehnte beim letzten Start die Anmeldung des Moduls ab (Passwort geändert, Datenbank ohne die Passwörter der Rollen wiederhergestellt) | einmal ein neues Passwort. Hilft es nicht oder gibt es die Rolle nicht mehr, bleibt das Modul aus, bis es neu installiert wird. Lässt sich das Verzeichnis nicht beschreiben, bleibt das alte Passwort, und der nächste Versuch folgt nach 15 Minuten; die übrigen Module hält das nicht auf |
| Kennung oder Prüfsumme in der Registry haben nicht die erwartete Form | ins Log schreiben; das Modul kommt nicht in den Stand, und es entsteht kein Pfad daraus |
| ein Eintrag oder Zugang gehört zu keinem installierten Modul mit Code | streichen, Rolle sperren |
| zu dem Modul läuft gerade ein Antrag | nichts, das macht der Lauf |

Alte Ordner räumt der Abgleich nicht auf, das macht die nächste Installation.

### Aufgehobene Pakete

Der Installer hebt in `cockpit.modul_paket` die Archive auf, so wie er sie geholt hat: je Modul mit Code den aktiven und den vorigen
Stand, je höchstens 5 MB. Damit kommt der Code nach einem Restore auch dann zurück, wenn eine Lizenz beendet oder die Quelle nicht
erreichbar ist; ob ein gemietetes Modul ruht, entscheidet davon unabhängig die [Lizenz](handbuch/admin/module.md#lizenz-kauf-und-miete-copi-261).

- Gespeichert wird in derselben Transaktion wie der Eintrag des Moduls. Scheitert die Installation, bleibt der bisherige Stand
  `aktiv`; dieselbe Version noch einmal verdrängt den vorigen nicht.
- **Nur mit gültiger Signatur des Herausgebers**, geprüft am Archiv selbst, beim Speichern und beim Holen. Ein Eintrag in
  `COCKPIT_FREMDER_CODE` reicht dafür nicht: Fremde Module ohne Signatur kommen weiter nur aus ihrer Quelle.
- Die Tabelle gehört der Rolle des Cockpits, ihr Inhalt gilt deshalb als fremd. Kennung, Version und Prüfsumme müssen zum aktiven
  Eintrag des Moduls passen, und das Paket besteht dieselben Prüfungen wie ein geholtes (Entpacken mit Grenzen, Manifest, Quelle,
  Erlaubnis für Code). Besteht es sie nicht, steht das im Log, und der Installer fragt die Quelle.
- Modulrollen dürfen die Tabelle nicht lesen. Gelöscht wird nie, die beiden Plätze werden überschrieben.
- **Zurückziehen reicht nicht zurück in die Tabelle:** Eine Version, die in der Quelle zurückgezogen ist, bleibt echt signiert und
  über die Tabelle einspielbar, solange sie dort liegt oder jemand mit Schreibzugriff auf die Datenbank sie wieder hineinlegt. Gegen
  eine fehlerhafte Version hilft nur eine neue.
