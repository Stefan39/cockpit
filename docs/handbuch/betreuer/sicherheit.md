# Sicherheit der Anmeldung

[Zurück zum Handbuch](../README.md)

## Rohe Better-Auth-Endpunkte (`/api/auth/*`)

Das serverseitig gerenderte Cockpit braucht sie im Browser nicht; die Seiten
arbeiten mit `auth.api.*` im Serverprozess. Erreichbar wären sie eine zweite
Tür an den Seiten vorbei — etwa `/two-factor/disable` mit gestohlener Sitzung
und Passwort oder `/sign-in/email` an der eigenen Ratenbegrenzung vorbei.
Deshalb gilt *deny by default*, auch für angemeldete Konten:

| Zustand | erreichbar |
| --- | --- |
| ohne Sitzung | nichts |
| Sitzung ohne zweiten Faktor | `/api/auth/get-session`, `/api/auth/sign-out` |
| Sitzung mit zweitem Faktor | `/api/auth/get-session`, `/api/auth/sign-out` |

Alles andere unter `/api/auth` — auch `/api/auth/two-factor/*` — antwortet mit
derselben neutralen 404 wie für Anonyme, ohne ablesbaren Unterschied. Freigegeben
sind **exakte Pfade**, keine Präfixe: `/api/auth/get-session/x`, der Pfad mit
abschließendem Schrägstrich, abweichende Groß-/Kleinschreibung und
Prozent-Kodierung bleiben zu.

**Einen weiteren Endpunkt freigeben** (etwa für die PWA; die Passkey-Einrichtung braucht keinen, sie läuft über eigene Routen) ist
eine bewusste, einzelne Entscheidung:

1. Begründen und beantworten, was der Endpunkt mit einer gestohlenen
   Sitzung anrichten kann.
2. Den Pfad in `AUTH_ERLAUBT` (`src/auth/zwei-faktor-tor.ts`) eintragen.
3. Die Erwartung in den Tests nachziehen: `AUTH_FREIGEGEBEN` in
   `test/zwei-faktor-tor.test.ts` und `ERREICHBAR_MIT_SITZUNG` in
   `test/auth-endpunkte-datenbank.test.ts`.

Eine Profil- oder Passwortseite im Cockpit bekommt dagegen eine eigene
serverseitige Route mit `auth.api.*`, nicht den rohen Endpunkt.

`test/auth-endpunkte-datenbank.test.ts` misst gegen die **installierte**
better-auth-Version: die Kandidaten stammen aus `auth.api`, ein Versionssprung
mit neuen Endpunkten wird also mitgemessen. Nach einem Update dieses Pakets
lohnt der Blick, ob ein neuer Endpunkt dazugekommen ist, der Zustand ändert.

## Anmeldung in zwei Schritten

Angemeldet wird in **zwei Schritten**:

1. `/anmelden` — E-Mail-Adresse und Passwort. Hat das Konto einen zweiten
   Faktor, entsteht hier **keine** Sitzung.
2. `/anmelden/code` — sechsstelliger TOTP-Code **oder** ein Ersatzcode aus der
   Einrichtung. Ein Ersatzcode gilt genau einmal. Erst dieser Schritt legt die
   Sitzung an.

Es gibt keinen Rücksprung-Parameter: nach der Anmeldung geht es immer auf `/`
(kein Ziel aus der Anfrage, also keine offene Weiterleitung). Falsches
Passwort, unbekannte Adresse und laufende Sperre liefern denselben Text mit
demselben Status — die Antwort verrät nicht, ob es ein Konto gibt.

## Ratenbegrenzung

Die Anmeldung zählt Fehlversuche **selbst**, in der Tabelle
`cockpit.anmeldeversuch` (Migration `0005_anmeldeversuch`):

| Schritt | Kennung | Grenze | Folge |
| --- | --- | --- | --- |
| Passwort | normalisierte E-Mail-Adresse, auch unbekannte | 5 in 15 min | 15 min Sperre |
| Passwort | Client-IP | 20 in 15 min | 15 min Sperre |
| Code | Konto | 5 in 15 min | 15 min Sperre |

Gespeichert wird nur der SHA-256-Hash der Kennung; die Tabelle sammelt also
keine Adressen. Gezählt wird ausdrücklich auch für Adressen ohne Konto — eine
Sperre, die nur bei existierenden Konten greift, wäre selbst die Auskunft
„dieses Konto gibt es". **Bewusst akzeptierter Preis:** wer eine Adresse kennt,
kann das zugehörige Konto 15 Minuten aussperren; laufende Sitzungen bleiben
davon unberührt.

**Reservieren, dann prüfen:** Ein Versuch wird in einer einzelnen atomaren
Anweisung gezählt, **bevor** Passwort oder Code geprüft werden, und die Prüfung
läuft nur innerhalb der Grenze. Andersherum — lesen, prüfen, dann zählen —
liefen gleichzeitige Anfragen gemeinsam durch, weil alle denselben Stand lesen,
bevor der erste Fehlversuch gezählt ist (gemessen: 40 von 40 Passwortprüfungen
statt 5). Eine erfolgreiche Anmeldung löscht den Zähler je Adresse bzw. Konto
und schreibt die Reservierung je IP wieder gut, damit rechtmäßige Anmeldungen
das IP-Budget des Büros nicht verbrauchen.

Warum nicht die Ratenbegrenzung von Better Auth: sie hängt im Router-Haken und
greift damit nur für Anfragen über `auth.handler`, nicht für die direkten
`auth.api.*`-Aufrufe der Anmeldeseite; sie ist von sich aus nur in Produktion
aktiv; sie hält ihre Zähler im Arbeitsspeicher und verliert sie bei jedem
Neustart; und sie kennt nur Burst-Regeln über wenige Sekunden.

## Bestätigung bei heiklen Aktionen

Eine übernommene Sitzung allein soll für folgende Aktionen nicht reichen: Token für einen Agenten erzeugen, Secret setzen oder
entfernen, Modul installieren oder aktualisieren, Konto bearbeiten, eigene Rollen vergeben oder entziehen, eine Person der Betreuung
einladen, den Zugang eines Betriebs-Admins wiederherstellen, einen Betriebs-Admin entfernen und eine Vertretung erteilen.

- Ist die Anmeldung älter als 15 Minuten, zeigt das Cockpit „Bitte bestätigen Sie, dass Sie es sind“: Passkey, Code der
  Authenticator-App oder Ersatzcode, nie das Passwort allein.
- Danach läuft die Aktion mit den eingegebenen Werten weiter. Recht und Eingaben werden dabei noch einmal geprüft.
- Die Bestätigung gilt 10 Minuten für diese Sitzung, für alle diese Aktionen und für „Anmeldung & Sicherheit“. **Abbrechen** führt
  zur Ausgangsseite.
- Nach fünf falschen Codes ist die Bestätigung 15 Minuten gesperrt, der Codeschritt der Anmeldung ebenso.
- Nach einem Neustart des Cockpits gilt keine offene Bestätigungsseite mehr. Beginnen Sie die Aktion dann neu.

Wie das gebaut ist, steht unter [Anmeldung](../entwickler/technik/anmeldung.md#bestätigung-direkt-in-der-aktion).

## Client-IP hinter dem Proxy

Der Cockpit-Dienst hat in `docker/compose.fragment.yaml` **keinen**
`ports`-Eintrag und ist nur über Caddy erreichbar. Caddy setzt
`X-Forwarded-For` selbst. Gemessen mit Caddy 2.11.4 und einem einfachen
`reverse_proxy` (wie im Fragment): ein vom Client mitgeschickter Wert wird
**ersetzt**, beim Cockpit kommt nur die Adresse der Gegenstelle an. Würde Caddy
einmal mit `trusted_proxies` betrieben, hängte es die Adresse **rechts** an.
Vertrauenswürdig ist deshalb in beiden Fällen genau der rechte Eintrag, alles
links davon hätte der Client geschrieben. Genau das wertet
`src/auth/client-ip.ts` aus; Fastifys `trustProxy` bleibt bewusst aus (es würde
den linken, also gewählten Wert liefern). Dieselbe Adresse bekommt Better Auth
über `advanced.ipAddress.ipAddressHeaders`, damit auch `session.ipAddress`
stimmt.

Ohne Proxy davor (direkt exponiert, kein vorgesehener Betriebszustand) kann ein
Client sich mit selbst gesetztem `X-Forwarded-For` beliebige IP-Kennungen
verschaffen; der Zähler je Adresse greift davon unabhängig weiter.

Formulare der Anmeldung prüfen zusätzlich die **Herkunft** (`Origin`/`Referer`
gegen `Host`). `SameSite=Lax` schützt nur Anfragen, die einen vorhandenen
Cookie brauchen — die Anmeldung braucht keinen, eine fremde Seite könnte sonst
jemanden unbemerkt in ein fremdes Konto setzen.

## Token stehen nicht im Log

`/erststart/<token>`, `/einladung/<token>` und `/zugang-wiederherstellen/<token>` tragen ein
Einmal-Token im Pfad, und Fastify schreibt die Adresse jeder Anfrage in den Log. Wer ihn liest —
auf dem Server, in einem Log-Sammler, in einem Support-Ausschnitt —, hätte sonst ein gültiges
Token (Erststart 24 Stunden, sonst 3). Deshalb geht die Adresse nur maskiert hinein
(`src/server/logging.ts`): nach dem Präfix steht `<token>`, auch bei anderer Schreibweise (Groß-/
Kleinschreibung, Prozent-Kodierung, doppelte Schrägstriche, `..`) und samt Abfrage. Das gilt für
alle drei Adressen. Passwörter stehen nie im Log: Fastify loggt keine Rümpfe, die Routen loggen nur
Meldungen.

## Agenten-Token aus der Verwaltung

Auf der Seite „Modul einrichten“ entstehen Token für die Agenten eines Moduls. So sind sie abgesichert:

- **Gebunden an ein Modul.** Das Token liest und meldet nur für dieses Modul (Rechte `vorgang_lesen` und `modul_schreiben`). Jede
  Anfrage zu einem anderen Modul und jede Route ohne Modul, etwa Befunde oder Update-Anträge, endet mit `403` und steht als
  `api_zugriff_abgelehnt` im Protokoll. Token vom Server (`api-token-erzeugen`) sind nicht gebunden und arbeiten wie bisher.
- **Einmal sichtbar.** Gespeichert ist nur der Hash. Das Token steht in genau einer Antwort, die kein Zwischenspeicher behalten darf,
  und nie in Adresse, Log, Protokoll oder Mail. Laden Sie die Seite neu, entsteht kein zweites.
- **Erzeugen** verlangt eine höchstens 15 Minuten alte Anmeldung oder die [Bestätigung mit einem zweiten
  Faktor](#bestätigung-bei-heiklen-aktionen) und bei einem Fachmodul für die Betreuung die Freigabe „Lesen und
  entscheiden“. Der Hauptbetreuer auf der Betreiber-Instanz setzt diese Freigabe selbst; die Seite führt ihn dorthin. Jedes neue Token löst das Sicherheitsereignis `kern.agent-token-neu` aus, mit Mail an die Betriebs-Admins; lässt es
  sich nicht speichern, entsteht kein Token. Es zählt die Freigabe, die beim Schreiben gilt; auch eine Vertretung des Betriebs-Admins
  braucht sie.
- **Eine gesenkte Freigabe sperrt keine Token.** Bestehende gelten weiter, bis sie jemand widerruft. Der Betriebs-Admin sieht unter
  Verwaltung → Betreuung je Modul, wie viele es sind.
- **Widerrufen** kann jeder mit dem Recht, Module zu installieren, auch ohne Freigabe und frische Anmeldung: Es nimmt nur Zugriff weg,
  und bei einem durchgesickerten Token zählt die Zeit.
- **Secrets** aus den Einstellungen bekommt ein Agent über die Agenten-API nie.
- **Vor einem Rückweg auf eine Version vor 2.10** gebundene Token widerrufen: Das ältere Image kennt die Bindung nicht, und sie gälten
  dort für alle Module.

## Installierte Module: wem das Cockpit vertraut

Ein Modul-Paket bringt eigenes SQL mit. Das Cockpit behandelt es als fremden Code und trennt es über Datenbankrollen:

| Rolle | wer sie benutzt | wann sie sich anmelden kann |
| --- | --- | --- |
| `cockpit_installer` | nur der Container des Installers | immer; sie führt nie SQL aus einem Paket aus |
| `<schema>_modul` | der Installer, für das SQL eines Pakets | nur während eines Laufs |
| `<schema>_agent` | der Agent des Moduls | erst nach `agent-zugang` |
| `<schema>_code` | der Code eines Moduls im laufenden Cockpit (nur bei `code` im Manifest) | erst, wenn sein Zugang eingerichtet ist; er bleibt über Updates gültig |
| `cockpit_leser` | das Cockpit, für die Views installierter Module | immer |

- **Der Installer ist ein eigener Dienst** ohne Port und Docker-Socket. Eingebunden ist nur das Volume `cockpit-module` mit dem
  Code der Module und den Datenbankzugängen dieses Codes (das Cockpit liest es nur), in Coolify dazu lesend der Ordner mit seiner `installer.env`. Er startet keine fremden
  Programme und holt Pakete nur von `api.github.com`, `codeload.github.com` und, falls eingerichtet, von der
  [privaten Quelle](../../modul-manifest.md#private-quelle). Er hat den Zugang des Cockpits (Anträge, Registry) und den der
  Rolle `cockpit_installer`, aber weder Sitzungsgeheimnis noch Mailzugang noch Schlüssel. Eine Sperre in der Datenbank sorgt
  dafür, dass nur einer arbeitet; verliert er sie, trennt er alle Verbindungen, bevor er weitermacht.
- **SQL aus einem Paket läuft angemeldet als `<schema>_modul`.** Die Rolle besitzt ihr Schema, ist in keiner anderen Rolle
  Mitglied und darf im Schema `cockpit` nichts. Vor jedem Lauf prüft der Installer außerdem, dass sie nirgends sonst anlegen
  darf und an keine Tabelle, View oder Folge in einem anderen Schema kommt, auch nicht über `PUBLIC`; sonst bricht er ab.
  Ausgenommen sind Objekte von Erweiterungen. Nicht geprüft sind Funktionen in anderen Schemata, die `PUBLIC` ausführen darf.
- **Nach jedem Lauf ist die Rolle zu**, auch nach einem gescheiterten: keine Anmeldung, kein Passwort, keine offene Sitzung.
  Auch ein Passwort, das eine Migration sich selbst gesetzt hat, gilt dann nicht mehr. Gelingt das nicht, gilt der Lauf als
  gescheitert und das Modul wird nicht aktiv. Blieb nach einem Absturz eine Rolle offen, sperrt der Installer sie zu Beginn des
  nächsten Laufs.
- **`<schema>_code` bleibt offen**, anders als `<schema>_modul`: Der laufende Code braucht sie, deshalb sperrt kein Lauf sie. Ihre
  Rechte vergibt das Modul selbst ([Modul-Manifest](../../modul-manifest.md#datenbankrolle-für-den-code)). Nach `sql/rechte.sql`
  und am Ende der Installation prüft der Installer, dass sie keine besonderen Rechte hat, in keiner Rolle Mitglied ist, nichts
  besitzt, nirgends anlegen darf, `TRIGGER` auf keiner Tabelle ihres Schemas hat und an keine Tabelle, View oder Folge außerhalb
  kommt, auch nicht über `PUBLIC`; sonst scheitert die Installation. Nicht geprüft sind Funktionen in anderen Schemata
  (`SECURITY DEFINER` erreicht sie nur mit `USAGE` auf dem Schema), temporäre Objekte und was die Rolle an sich selbst ändert
  (Passwort, Einstellungen; ein neu eingerichteter Zugang setzt beides zurück).
- **Was die Leserolle sieht, prüft der Installer zweimal:** vor dem Abschluss und noch einmal danach. Hat sich dazwischen etwas
  geändert, nimmt er der Leserolle das ganze Schema. Dann zeigt auch die bisherige Version des Moduls keine Daten mehr, bis eine
  Installation gelingt. Installieren Sie die bisherige Version noch einmal: Das stellt ihre Views und Rechte wieder her.
- **Kein Schema heißt wie eine Rolle.** PostgreSQL sucht Namen ohne Schemaangabe zuerst im Schema, das wie die angemeldete Rolle
  heißt; der Code des Moduls liefe sonst in deren Sitzungen. Der Installer lehnt solche Pakete ab. Legen Sie deshalb auch später
  **nie eine Datenbankrolle an, die wie das Schema eines Moduls heißt**.
- **Passwörter** entstehen je Verbindung zufällig. Die Datenbank bekommt nur den Prüfwert (SCRAM), damit sie auch in deren Log
  nicht stehen. Gründe im Antrag sind gekürzt und nennen keine Verbindungsadressen.
- **Ein Paket ersetzt nur ein Modul aus derselben Quelle.** Sonst bekäme ein fremdes Paket Schema und Daten eines vorhandenen.

Was die Trennung **nicht** leistet:

- Der Code eines Moduls läuft ohne Sandbox im Prozess des Cockpits. Die Rolle `<schema>_code` begrenzt nur, was er über die Kern-API in
  der Datenbank darf; böswilliger Code könnte die Umgebung des Cockpits, dessen Datenbankzugang und die Zugänge anderer Module lesen.
  Eine gültige Signatur oder ein Eintrag in `COCKPIT_FREMDER_CODE` heißt deshalb volles Vertrauen.
- Alle installierten Module teilen sich `cockpit_leser`. Eine bösartige View kann darüber lesen, was andere installierte Module
  in ihren Views zeigen; schreiben oder auf Tabellen zugreifen kann sie nicht.
- Ein Paket kann Large Objects anlegen (`lo_create`). Sie liegen außerhalb jedes Schemas, gehören `<schema>_modul`, und der
  Installer sieht sie nicht; sie belegen Platz und kommen mit in jede [Sicherung](sicherung.md). `SELECT oid, lomowner::regrole FROM
  pg_largeobject_metadata` zeigt sie.
- Trigger an Tabellen eines Moduls laufen mit den Rechten dessen, der schreibt, also des Agenten. Geben Sie `<schema>_agent`
  deshalb keine Rechte außerhalb des Modulschemas.
- Wird ein bisher von Hand eingespieltes Modul durch ein Paket ersetzt, liest das Cockpit bis zum Abschluss die alten Views noch
  mit seiner eigenen Rolle, auch Funktionen des Moduls darin. Übergeben Sie ein Schema (`installer-sql --schema`) nur an ein
  Modul, dessen Herausgeber Sie schon bisher vertraut haben.
