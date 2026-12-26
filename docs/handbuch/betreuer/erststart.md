# Erststart

[Zurück zum Handbuch](../README.md)

Solange in der Datenbank kein Benutzer existiert, erzeugt das Cockpit bei
**jedem** Start ein Erststart-Token (32 Byte Zufall) und gibt es als
abgegrenzten Block auf `stdout` aus — ausgegeben wird ein Token, nie ein
fertiges Passwort, und ausschließlich auf der Konsole:

```
docker compose logs cockpit
```

Der Link `<basis-url>/erststart/<token>` führt einmalig zum Anlegen des ersten
Zugangs. Das Token gilt 24 Stunden, verfällt bei der ersten Nutzung und sobald
ein Benutzer existiert; ein Neustart entwertet ein noch offenes Token und gibt
ein neues aus. Gespeichert wird nur der SHA-256-Hash. Die Wurzelseite zeigt
währenddessen die Anmeldeseite, die das Verfahren mit keinem Wort nennt.

Direkt nach dem Anlegen verlangt das Cockpit die Einrichtung eines zweiten
Faktors (Passkey oder TOTP, siehe [Anmeldung: Umsetzung](../entwickler/technik/anmeldung.md)). Die Seite zeigt dafür einen **QR-Code**, den die
Authenticator-App scannt; Geheimnis und Einrichtungs-Adresse stehen nirgends
als Text auf der Seite. Der Code entsteht serverseitig als inline-SVG (kein
externer Dienst, kein JavaScript), die Antwort trägt `Cache-Control: no-store`.
Bis der Faktor einmal erfolgreich geprüft wurde, leitet eine zentrale Weiche
jede Route auf die Einrichtungsseite um. Eine
Selbstregistrierung gibt es nicht — weitere Zugänge entstehen später per
E-Mail-Einladung.

Das Konto, das so entsteht, ist der **Betreuer** ([Rollen](../entwickler/technik/rollen.md)): der Zugang
für die Person, die die Betreuung der Instanz übernimmt, nicht der des
Betriebs-Admins beim Kunden. Scheitert die Vergabe der Rolle, wird das eben
angelegte Konto wieder zurückgenommen, und der Erststart lässt sich mit einem
Neustart (neues Token) wiederholen.

Hat der Betreuer den zweiten Faktor eingerichtet, führt das Cockpit ihn zum [Ersteinrichtungs-Assistenten](ersteinrichtung.md), solange die Pflichtschritte (Domain und SMTP-Testmail) offen sind. Bestehende Instanzen gelten nach dem Umstieg auf 2.0 als eingerichtet.
