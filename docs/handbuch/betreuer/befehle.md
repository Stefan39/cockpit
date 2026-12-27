# Server-Kommando

[Zurück zum Handbuch](../README.md)

Für alles, was nicht über die Oberfläche gehen darf, gibt es ein Kommando auf dem
Server. Die Vertrauensgrenze ist der **Serverzugang**: wer `docker compose exec`
ausführen kann, darf es, es gibt keine eigene Anmeldung — und das öffentlich
erreichbare Cockpit kennt diese Befehle nicht.

```bash
docker compose exec cockpit node dist/cli/index.js <befehl> [optionen]
npm run cli -- <befehl> [optionen]        # lokal, mit geladener .env
```

| Befehl | Zweck |
| --- | --- |
| `erststart` | neues Erststart-Token (entwertet offene), **nur solange noch kein Benutzer existiert** |
| `einladung --email <adresse> --rolle <betriebs_admin\|betrieb_mitarbeiter>` | Einladung **ohne Mail**, für Kunden ohne Mail oder mit heikler Adresse; der Link kommt auf stdout |
| `betreuer-uebergeben --an <adresse> [--bisheriger-wird <betriebs_admin\|betrieb_mitarbeiter\|weitere>]` | Betreuer-Rolle an ein anderes Konto übergeben (siehe [Betreuer wechseln](#betreuer-wechseln)) |
| `migrieren [--status \| --zurueck --bestaetigt]` | Schema anlegen und nachziehen (siehe [Schema und Migrationen](schema-migrationen.md)); **mit `docker compose run --rm`**, nicht `exec`, weil das Cockpit ohne Schema nicht startet |
| `kern-update naechster \| start <id> \| status <id> \| fehlgeschlagen <id> <grund>` | einen freigegebenen Antrag auf ein neues Cockpit-Image abholen und seinen Stand melden. Nutzt [`cockpit-aktualisieren.sh`](../../installation.md#8-update); von Hand nur beim Update von Hand |
| `entsperren --konto <adresse>` | Zugang bei **verlorenem zweitem Faktor** wiederherstellen (siehe [Zweiter Faktor verloren](#zweiter-faktor-verloren)); der Link kommt auf stdout |
| `api-token-erzeugen --name <name> --scope <recht> [--scope …]` | Zugang der **Agenten-API** anlegen (siehe [Agenten-API](../../agenten-api.md)); das Token kommt einmalig auf stdout |
| `api-token-auflisten` | alle Zugänge mit Nummer, Name, Rechten und Stand, bei einem [gebundenen Token](sicherheit.md#agenten-token-aus-der-verwaltung) auch sein Modul — nie ein Token |
| `api-token-widerrufen --id <nummer>` | einen Zugang sofort und endgültig widerrufen |
| `vapid-erzeugen` | das Schlüsselpaar für Web Push erzeugen und einmal ausgeben (`COCKPIT_VAPID_PUBLIC_KEY`, `COCKPIT_VAPID_PRIVATE_KEY`). Braucht keine Datenbank; ein neues Paar entwertet alle Abos |
| `modul-einspielen [--herkunft <text>]` | Modul-Block (YAML) von stdin einspielen (siehe unten) |
| `module-auflisten` | die aktiven Module mit Kennung, Version, Zeitpunkt des Einspielens und Betreuer-Zugriff |
| `installer-sql [--schema <name> …]` | das SQL für die Datenbankrollen des Installers **ausgeben**; ausgeführt wird nichts (siehe unten) |
| `agent-zugang <kennung>` | neues Passwort für die Datenbankrolle `<schema>_agent` eines installierten Moduls, einmalig auf stdout; nur im Container des Installers (siehe unten) |
| `umstellen-2-0 [--ausfuehren]` | bestehende Instanz auf 2.0 umstellen: Gruppen „Module“ und „Weitere Module“, je Grundrolle ein Rollen-Dashboard. Ohne `--ausfuehren` ein Probelauf, der nichts schreibt; Handelnder ist der Hauptbetreuer (ohne ihn Exit 1); ein zweiter Lauf ändert nichts. Ablauf: [Umstieg auf 2.0](umstieg-2-0.md) |
| `modul-signieren schluessel <datei>` | das Schlüsselpaar eines Herausgebers erzeugen: `<datei>` (privat, mit Passphrase) und `<datei>.pub`. Überschreibt nichts, braucht keine Datenbank |
| `modul-signieren <ordner> --schluessel <datei>` | den Stand von `HEAD` eines Modul-Repos unterschreiben (siehe [Signatur](../../modul-manifest.md#signatur)) |
| `pipeline-repo` | die Einstellungen eines Repos der [Entwicklungspipeline](pipeline.md) (YAML) von stdin anlegen oder ersetzen |
| `pipeline-repos` | die Repos der Pipeline mit Quelle, Basis-Branch, Phase und Auto-Merge |
| `pipeline-anbieter` | den Zustand der KI-Anbieter der Pipeline zeigen |
| `pipeline-anbieter-setzen --anbieter <claude\|codex\|gemini\|copilot> --zustand <ok\|aus>` | einen KI-Anbieter von Hand zurücksetzen oder abschalten |
| `pipeline-freigaben` | die PRs der Pipeline, die auf eine Freigabe warten, älteste zuerst; nur lesend |
| `verbrauch-kosten-neu` | die Kosten im KI-Verbrauchsprotokoll neu aus der Preistabelle rechnen (nach einem nachgetragenen oder berichtigten Preis). Seit Migration 0058 rechnet ein Trigger auf cockpit.preis automatisch nach; das Kommando ist nur noch für den Notfall. |

`--hilfe` zeigt die Nutzung und braucht keine Datenbank. Die Befehle brauchen
`DATABASE_URL`; die Adresse in den Links kommt aus `COCKPIT_DOMAIN` (ohne sie
`http://localhost:PORT`), beides sind im Container schon die Werte der Anwendung.

**Installer einrichten (`installer-sql`).** Der Installer spielt Module aus Paketen ein. Er braucht PostgreSQL 16
oder neuer und zwei eigene Datenbankrollen, die nur ein Superuser anlegen kann:

| Rolle | darf |
| --- | --- |
| `cockpit_installer` | sich anmelden, Rollen anlegen (`CREATEROLE`) und Schemata anlegen; kein Superuser |
| `cockpit_leser` | sich anmelden; Leserechte bekommt sie erst vom Installer, nur auf die Views installierter Module |

```bash
docker compose exec -T cockpit node dist/cli/index.js installer-sql > installer.sql
```

Der Befehl braucht keine Datenbank. Wie Sie die Datei in `psql` ausführen, steht in ihrem Kopf; nach den beiden Passwörtern
fragt `psql`, in der Datei stehen sie nicht. Andere Rollennamen nimmt der Befehl aus `COCKPIT_INSTALLER_URL` und
`COCKPIT_LESER_URL`, wenn sie gesetzt sind. Ein zweiter Lauf ist erlaubt und setzt die Passwörter neu.

**Ein vorhandenes Schema übergeben.** Meldet eine Installation, dass ein Schema oder eine Rolle nicht dem Installer gehört,
führen Sie die Ausgabe von `installer-sql --schema <name>` aus (mehrfach möglich), aber **nur, wenn das Schema schon zu diesem
Modul gehört**: Das Paket kann danach alles darin lesen, ändern und löschen. Schema, Tabellen, Folgen, Views, Funktionen,
Typen und erweiterte Statistiken gehören danach `<schema>_modul`; vorhandene Rollen `<schema>_agent` und `<schema>_code` kann
der Installer dann verwalten. Vergebene
Rechte an diesen Objekten bleiben, auch die eines bisherigen Eigentümers. Heißt die Rolle eines Agenten anders, bleibt sie
unberührt. Das Skript bricht ganz ab, ohne etwas zu ändern, wenn

- es das Schema nicht gibt oder eine Datenbankrolle genauso heißt,
- eine View oder Regel darin auf Tabellen außerhalb des Schemas zugreift, oder
- eine Funktion darin `SECURITY DEFINER` ist.

Solche Views und Funktionen laufen mit den Rechten ihres Eigentümers. Als `<schema>_modul` kämen sie an nichts außerhalb des
Schemas und scheiterten erst beim nächsten Gebrauch. Die Meldung nennt sie: Entfernen Sie sie, beschränken Sie Views auf das
Schema, oder stellen Sie Funktionen auf `SECURITY INVOKER` um, und führen Sie das Skript dann noch einmal aus.

**Agentenzugang (`agent-zugang`).** Nennt das Manifest eines Moduls einen Agenten mit `datenbank: true`, legt der Installer die
Rolle `<schema>_agent` an, ohne Passwort und ohne Anmeldung. Dieser Befehl setzt ihr ein Passwort und zeigt es einmal; jeder
weitere Aufruf ersetzt es. Offene Verbindungen des Agenten bleiben dabei bestehen.

```bash
docker compose exec cockpit-installer node dist/cli/index.js agent-zugang <kennung>
```

**Unter Coolify** steht `COCKPIT_INSTALLER_URL` nicht in der Umgebung des Containers, sondern in der
[Datei des Installers](ersteinrichtung.md#coolify-die-datei-des-installers). Befehle, die sie brauchen (`agent-zugang`, bei eigenen
Rollennamen auch `installer-sql`), starten dort mit derselben Angabe wie der Dienst, auf dem Server:

```bash
docker exec <installer-container> node --env-file=/run/geheim/installer.env dist/cli/index.js agent-zugang <kennung>
```

**Ausgabe und Exit-Codes.** Ergebnis und Token stehen **nur auf stdout**, Fehler
und Hinweise auf stderr, nichts davon in einem Log: die Ausgabe von
`docker compose exec` landet nicht in `docker logs`. Der Link mit dem Token steht
genau einmal in der Ausgabe und wird nirgends gespeichert (in der Datenbank nur der
Hash). Exit-Codes: `0` erledigt, `1` abgelehnt oder fehlgeschlagen, `2` falsche
Bedienung (auch ein fehlendes `DATABASE_URL`). Nur `kern-update` kennt außerdem `3`
(der Antrag steht in einem anderen Status) und `4` (diesen Antrag gibt es nicht); es
wartet höchstens einige Sekunden auf die Datenbank und endet dann mit `1`.

**Signieren (`modul-signieren`).** Nur für Herausgeber von Modulen, die eigenen Code haben oder ihn gerade aufgeben, auf dem eigenen Rechner: siehe
[Signatur](../../modul-manifest.md#signatur).

**`modul-freigabe` entfällt.** Den Betreuer-Zugriff auf ein Fachmodul setzt der Betriebs-Admin unter Verwaltung › Betrieb und Daten › Betreuung; auf der Betreiber-Instanz (`COCKPIT_BETREIBER_INSTANZ=ja`) tut das der Betreuer dort selbst. Der alte Befehl antwortet mit Exit-Code 2 und einem Hinweis darauf.

**Manifest einspielen.** `modul-einspielen` akzeptiert statt eines Blocks auch ein Modul-Manifest (oberster
Schlüssel `manifest: 1`, mit `ansicht`); Einzelheiten und Fehlermeldungen in `docs/modul-vertrag.md`. `module-auflisten`
zeigt dazu die Spalte „Format".

**Modul-Einspielen.** `modul-einspielen` liest einen `cockpit:`-Block (YAML) von der
Standardeingabe — direkt oder unter dem Schlüssel `cockpit:`, wie er in einer Agent-Blueprint-YAML steht
(sodass sich der Abschnitt direkt aus so einer Datei herauspipen lässt). Geprüft wird streng, bevor sich
etwas ändert: erst das Schema (Kennung, Ansichtstyp — von den fünf vorgesehenen sind `liste-detail` und `kennzahlen`
umgesetzt, jeder andere scheitert mit einer eigenen Meldung —, View-Name, Spalten, Rollen), dann der
Katalog (die genannte View muss im Schema `cockpit` existieren, die Pflichtspalten `id`/`titel`/`status`/
`aktualisiert_am` im richtigen Typ tragen und jede deklarierte Spalte besitzen; ist eine andere Rolle als
`betreuer` freigegeben, darf die View nirgends die Spalte `text_intern` verwenden). Eine erfolgreiche
Prüfung legt eine neue, sofort aktive Version in `cockpit.modul` an — Versionen zählen je Kennung ab 1,
und die bisher aktive Version wird in derselben Transaktion deaktiviert. Ein unveränderter Block (gleiche
Prüfsumme wie die aktive Version) meldet „unverändert" und legt nichts an. Scheitert irgendein Schritt,
bleibt die bisher aktive Version aktiv (Rollback). Die Registry lebt in der Datenbank, nicht im Image
(„Modulseiten sind deklariert, nicht programmiert") — ein Modul-Update kommt ohne Image-Wechsel und ohne
Neustart aus. `module-auflisten` zeigt, was gerade aktiv ist.

**Token verloren?**

- Erststart-Token: `erststart`. Ohne Kommando bleibt nur ein Neustart der
  Anwendung, der bei jedem Start ohne Benutzer ein neues Token ausgibt (lokal: den
  Dev-Server neu starten). Mit einem vorhandenen Benutzer lehnt `erststart` ab und
  erzeugt nichts: das Token wäre wertlos.
- Einladung ohne Mail: `einladung`, der Link gilt 3 Stunden und ist einmal
  einlösbar; eine frühere offene Einladung an dieselbe Adresse wird entwertet. Die
  Rolle `betreuer` vergibt dieser Befehl nicht: Weitere Betreuer-Personen lädt der Hauptbetreuer in der
  Oberfläche ein ([Weitere Betreuer-Personen](betreuung.md#eine-person-einladen)).

## Betreuer wechseln

Die neue Person braucht zuerst ein eigenes, aktiviertes Konto:

1. `einladung --email <adresse> --rolle betriebs_admin` (oder `betrieb_mitarbeiter`),
   die Person löst den Link ein und richtet ihren zweiten Faktor ein.
2. `betreuer-uebergeben --an <adresse>`. Der bisherige Betreuer wird Mitarbeiter,
   mit `--bisheriger-wird betriebs_admin` Betriebs-Admin, mit `--bisheriger-wird weitere`
   ein weiterer Betreuer ohne Ablauf. Danach gibt es genau einen Hauptbetreuer; weitere
   Betreuer bleiben, wie sie sind. Das Ziel darf auch ein weiterer Betreuer sein (er verliert
   dabei seinen Ablauf), nicht aber ein gesperrter. Lehnt das Kommando ab (Konto unbekannt,
   nicht aktiviert, schon Hauptbetreuer), bleibt alles unverändert.

## Zweiter Faktor verloren

Wer sein Gerät verliert und keine Ersatzcodes mehr hat,
kommt nicht mehr an. Es gibt bewusst **keinen E-Mail-Reset**: das Ende der
Kette ist der Betreuer am Server.

1. **Erst die Person prüfen**, nicht das Konto: Rückruf über einen bekannten Weg (Telefon,
   persönlich), nie über die Adresse des Kontos. Wer den Link bekommt, kann das Konto übernehmen.
2. `docker compose exec cockpit node dist/cli/index.js entsperren --konto <adresse>`
3. Das Kommando entfernt in **einer** Transaktion alle Faktoren (TOTP, Passkeys, Ersatzcodes,
   offene Anmeldungen), beendet alle Sitzungen, **entwertet das Passwort**, meldet die Push-Abos ab und gibt einen Link aus:
   3 Stunden gültig, einmal einlösbar, in der Datenbank nur als Hash. Scheitert etwas, bleibt das
   Konto unverändert.
4. Den Link **persönlich übergeben**, nicht per Mail oder Chat: er steht nirgends sonst.
5. Die Person öffnet `/zugang-wiederherstellen/<token>`, setzt ein neues Passwort und richtet
   **sofort** einen neuen zweiten Faktor ein (Passkey oder TOTP). Die Einrichtung ist nicht
   optional: bis dahin hat das Konto keinen Faktor.
6. Wird der Link nicht innerhalb der 3 Stunden eingelöst, bleibt das Konto gesperrt (das alte
   Passwort ist ungültig). Dann noch einmal `entsperren`: der alte Link wird entwertet.

**Wer davon erfährt.** Bei einem Betriebs-Admin bekommen die anderen Betriebs-Admins mit Zugang die Sicherheitsmail „Zugang eines
Betriebs-Admins wurde wiederhergestellt“. Bei Mitarbeitern und Betreuern geht keine Mail hinaus. Das entsperrte Konto selbst bekommt
keine, und solange es gesperrt ist, auch keine anderen Sicherheitsmails und keinen Push. Push schaltet die Person danach neu ein.

Der Befehl zeigt zuerst den Link und verschickt dann die Mail. Hat sie niemanden oder nicht alle erreicht, steht das auf stderr. Der
Befehl endet trotzdem mit Exit-Code 0, das Entsperren gilt. Informieren Sie die Betriebs-Admins dann selbst:

- kein Mailversand eingerichtet,
- kein Betriebs-Admin mit Zugang außer diesem Konto,
- einige haben die Mail bisher nicht bekommen (mit ihrer Zahl),
- es ließ sich nicht feststellen, ob die Mail hinausging.

`entsperren` entfernt das Konto nicht. Offene Einladungen der Person und Links, die sie ausgestellt hat, gelten weiter. Soll sie keinen
Zugang mehr haben, [entfernen Sie das Konto](betriebs-admins.md#wenn-ein-betriebs-admin-geht).

Warum das Passwort mit entwertet wird: Würde das Kommando nur den Faktor entfernen, könnte danach
**jeder, der das Passwort kennt,** ein eigenes Gerät binden. Bei einem
neuen Konto begrenzt ihn der 72-h-Verfall; bei einem aktivierten Konto (`aktiviert_am` gesetzt,
bleibt beim Entsperren erhalten, das Konto verfällt also nicht) greift der Verfall bewusst nicht.
Das Passwort ist deshalb ein **gültiger Argon2id-Hash eines verworfenen Zufallswerts**, kein
Marker: ein Marker ließe die Anmeldung messbar schneller scheitern und verriete „dieses Konto ist
in Wiederherstellung".

- **Der Betreuer ist entsperrbar** (sonst sperrt ein verlorener Faktor die Instanz aus). Das Kommando
  warnt auf stderr, bricht nicht ab; sein Zugang ist bis zum Einlösen gesperrt.
- **Eine unbekannte Adresse** endet mit Exit-Code 1 und einer klaren Meldung: wer das Kommando
  ausführt, hat Serverzugang, eine Auskunft ist hier richtig.
- **Bekanntes Restrisiko:** Nach dem Einlösen hat das Konto bis zur Einrichtung des neuen Faktors
  keinen zweiten Faktor, und `aktiviert_am` verhindert den 72-h-Verfall. Bricht die Person die
  Einrichtung ab, gilt wieder „wer das neue Passwort kennt, kann ein Gerät binden". Dann erneut
  entsperren.
- **Nicht Teil:** Selbstbedienungs-Reset per E-Mail (bewusst nicht).
- Die Route `/zugang-wiederherstellen/<token>` liegt in der Anonym-Allowlist des Tors, nicht unter
  `/api/auth`; ohne Token, mit unbekanntem, abgelaufenem oder verbrauchtem Token antwortet sie mit
  derselben neutralen 404 wie die Einladung. Den Faktor-Zustand liest niemand aus der Spalte des
  Plugins: `cockpit.zweite_faktoren_entfernen` (Migration `0014`) ist die Gegenstelle zu
  `zweiter_faktor_aktiv` und die einzige Stelle, die weiß, was ein Faktor ist. Kommt ein weiterer Faktor
  hinzu, gehört er in beide.

Jeder Aufruf steht im Protokoll (Akteur `konsole`), nie mit Token oder Adresse.
