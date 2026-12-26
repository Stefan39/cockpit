# Zustandsbild: Tabellen und Regeln

[Zurück zum Handbuch](../../README.md)

## Die Tabellen

Migration `0015_zustandsbild` legt fünf Tabellen an. Sie sind der Vertrag zwischen dem Admin-Agenten (der
meldet) und dem Cockpit (das zeigt und beantragt): **das Cockpit prüft nichts selbst**. Die Regeln
stehen als Constraint oder Trigger **in der Datenbank**, nicht nur in einer Route, damit ein späterer Fehler
im Anwendungscode sie nicht aufweichen kann.

| Tabelle | Inhalt | Regeln der Datenbank |
| --- | --- | --- |
| `wache` | Herzschlag je Wache: Kennung, erwarteter Takt, letzter Lauf; dazu der Anzeigename (Migration `0017`) | `letzter_lauf` ist NULL, solange nie gemeldet wurde (kein erfundener Zeitpunkt); Takt > 0; Anzeigename NULL oder 1–60 Zeichen mit mindestens einem sichtbaren Zeichen |
| `befund` | eine Meldung einer Wache: Status `gruen`/`gelb`/`rot`, Text intern, Klartext für den Kunden | `kundensichtbar` ist per Default `false`; sichtbar wird ein Befund nur mit Klartext (`text_kunde`), denn der Kunde sieht nie den Rohbefund |
| `agent` | Inventar, das der Admin-Agent liefert: Rolle, Version, Grenzen, Zeitplan | je Agent eine Zeile (neues Inventar überschreibt); Grenzen sind ein Objekt, Zeitplan eine Liste |
| `instanz` | genau eine Zeile: Version und Digest des laufenden Cockpits | `id` ist immer `true` (keine zweite Zeile); Digest nur als vollständiger `sha256:`-Wert oder NULL |
| `eingriff` | der Update-Antrag („das Cockpit beantragt, es aktualisiert nichts") | siehe unten |

## Der Eingriff (`eingriff`)

Die Kette ist `beantragt → freigegeben → laeuft → erledigt | fehlgeschlagen`; **jede andere
Kante lehnt die Datenbank ab** (Trigger `eingriff_kette`), auch Rückwärts und Überspringen. `haengt` (länger
als 15 Minuten in `laeuft`) wird nie gespeichert, sondern beim Lesen abgeleitet. Nach dem Antrag stehen Art,
Ziel-Digest, Rückweg (`digest_vorher`), Antragsteller und Antragszeitpunkt fest: die Freigabe lautet auf
Vorgangs-ID und Ziel-Digest, änderte sich der Digest, wäre sie wertlos. Die Zeitstempel je Übergang setzt die
Datenbank; wer sie von Hand mitgibt, wird abgelehnt statt stillschweigend überschrieben. Zuerst gab es nur die
Art `cockpit-image`, `modul` kam mit Migration `0040` dazu (unten). `digest_vorher` steht in derselben Zeile, der
Rückweg ist damit ein Befehl und keine Recherche.

Seit Migration `0018_update_antrag` gibt es eine fünfte Kante `beantragt → zurueckgezogen`: ein Antrag,
der noch nicht freigegeben ist, lässt sich zurücknehmen; ein freigegebener nicht mehr. Und es gibt **höchstens einen
offenen Antrag** je Art (`beantragt`, `freigegeben`, `laeuft`; partieller Unique-Index `eingriff_ein_offener_antrag`),
auch mit anderem Ziel — für den Admin-Agenten stehen nie zwei Updates des Cockpits zugleich an.

Seit Migration `0020_eingriff_lebenszyklus` trägt ein Eingriff ab der Freigabe eine **Ziel-Version**
(`ziel_version`, SemVer ohne Build-Metadaten wie `1.5.0`): der Admin-Agent nennt sie mit der Freigabe, danach steht sie
fest (`eingriff_ziel_version_passt`, `eingriff_ziel_version`). Und **`laeuft → erledigt` gilt nur mit Beleg**: wenn
`cockpit.instanz` genau diesen Ziel-Digest und diese Version (ohne den Commit) meldet (`eingriff_ohne_beleg`). Warum die
Version zählt: der Digest der Selbstmeldung kommt aus der Umgebung — bliebe beim Update die `image:`-Zeile stehen,
meldete das alte Image den neuen Digest; die gebackene Version verrät es.

Seit Migration `0040_modul_update` gibt es die Art **`modul`**: statt der Digests `modul_kennung`,
`ziel_commit` (7–40 Hex) und `herkunft_vorher` (der Weg zurück), beide Formen schließen einander aus
(`eingriff_art_passt`). Dazu `fehler_grund` für beide Arten (nur mit `fehlgeschlagen`, danach fest). Der offene Antrag
ist seitdem **je Art und Modul** eindeutig. `laeuft → erledigt` gilt beim Modul nur, wenn die aktive Version des Moduls
aus dem Ziel-Commit stammt (Trigger `eingriff_modul`); der Beleg des Images (`eingriff_lebenszyklus`) gilt nur für seine
Art.

## Woher der Digest kommt

Er kommt nicht aus dem Image: Ein Image kann seinen eigenen Digest nicht enthalten (er ist ein Hash
über den Inhalt). Er wird deshalb beim Deployment mitgegeben (`COCKPIT_IMAGE_DIGEST`); lokal bleibt er leer. Die
Selbstmeldung selbst steht unter [Selbstmeldung beim Start](updates.md#selbstmeldung-beim-start).

Getestet ist das Schema in `test/zustandsbild-schema-datenbank.test.ts` (Regeln der Tabellen, jede
erlaubte und jede verbotene Kante der Kette, Up und Down gegen eine leere Datenbank).
