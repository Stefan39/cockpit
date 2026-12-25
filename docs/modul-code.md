# Modulcode: Laufzeit und Kern-API

Ein Modul mit `code` ([Manifest](modul-manifest.md#module-mit-code)) bringt eigene Seiten unter `/module/<kennung>/seiten` mit und
bekommt dafür eine kleine Kern-API (`code.api: 1`). **Stand heute:** Die Laufzeit steht; das Laden aus dem Paket und die
Installation folgen, installiert und ausgeführt wird noch kein Code.

## Einstieg

Die Typen und `modul()` kommen aus `@stefan39/cockpit/modul-api`. Zur Laufzeit findet ein Modul das Paket des Kerns nicht: es
bündelt `modul()` mit.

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
wiederholten Feldern gilt der letzte. Kopfzeilen, Cookies, Sitzung und Umgebung bekommt der Code nicht.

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
| `db.query(sql, werte?)` | auf dem Pool des Moduls mit der Rolle `<schema>_code`: höchstens 3 Verbindungen; auf eine Verbindung und je Abfrage wird höchstens 10 Sekunden gewartet |
| `db.transaktion(arbeit)` | eine Transaktion von höchstens 10 Sekunden; wirft `arbeit`, wird sie zurückgenommen. Fängt `arbeit` einen Abfragefehler selbst ab, wirft `transaktion`, denn gespeichert ist nichts. Nach dem Ende nimmt ihr `db` nichts mehr an |
| `einstellungen()` | die eigenen Werte samt Standardwerten und Secrets; Ungesetztes fehlt. Ohne `COCKPIT_SCHLUESSEL` gilt ein Secret als nicht gesetzt |
| `ereignis(kennung, daten)` | eine Art aus `ereignisse`; für `daten` gilt dasselbe wie bei `POST /intern/ereignis` |
| `protokoll(text)` | ein Eintrag `modul_meldung`: eine Zeile bis 200 Zeichen; Modul und Konto setzt der Kern |

Der Pool des Kerns, die Sitzung, die Umgebung und die Anwendung selbst sind nicht erreichbar.

Ein Secret, das `einstellungen()` geliefert hat, nehmen `ereignis` und `protokoll` nicht an. Das Protokoll wird nie geändert oder
gelöscht: keine personenbezogenen Daten und nichts Vertrauliches hineinschreiben.
