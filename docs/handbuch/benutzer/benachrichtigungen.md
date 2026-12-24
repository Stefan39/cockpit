# Benachrichtigungen

[Zurück zum Handbuch](../README.md)

Die Glocke oben rechts zeigt, was neu ist: Chat-Nachrichten, Mails und andere Zeilen aus den Postfächern der Module und
Meldungen aus dem Betrieb. Die Seite **Benachrichtigungen** (`/benachrichtigungen`) zeigt dasselbe vollständig und mit
Filtern.

## Die Glocke

![Die geöffnete Glocke mit Reitern und den jüngsten Einträgen](../bilder/navigation-glocke-offen.png)

- **Die Zahl** an der Glocke zählt alles Ungelesene (über 99 steht „99+").
- **Reiter:** „Alle", „Nachrichten" (Chat, Mails der Module, offene Freigaben) und „Meldungen". Die Zahl im Reiter ist das
  Ungelesene dort. Die Reiter erscheinen, sobald die Seite geladen ist; mit den Pfeiltasten wechseln Sie zwischen ihnen.
- **Reihenfolge:** Ungelesenes steht oben (mit Punkt, Titel fett), darunter die jüngsten schon gelesenen Einträge. Die
  gelesenen lädt die Glocke erst, wenn Sie sie öffnen; bis dahin enthält die Seite nur das Ungelesene. Gibt es nichts
  Ungelesenes, zeigt die Glocke die letzten Einträge. Esc schließt nur das oberste Element: ist die Glocke offen, schließt
  es sie und lässt die Navigation stehen.
- **Alle als gelesen** setzt den Lesestand für Chat, Meldungen und alle Postfächer, die Sie sehen. Nur dieser Knopf und das
  Öffnen der jeweiligen Seite markieren etwas als gelesen; die Seite Benachrichtigungen tut es nie.
- **Alle Benachrichtigungen** unten in der Glocke führt zur Seite; daneben stehen die Wege zu Chat und Meldungen.

## Die Seite Benachrichtigungen

![Die Seite Benachrichtigungen mit Filtern und Liste](../bilder/benachrichtigungen-uebersicht-desktop.png)

Eine Liste, neueste zuerst, höchstens 100 Einträge. Jede Zeile zeigt Titel, Art („Nachricht" oder „Meldung"), Herkunft und
Zeit und führt aufs Ziel: Chat-Nachrichten in den Chat (so bleibt auch der Koordinator erreichbar), Meldungen auf die
Seite Meldungen, Mails und andere Zeilen auf ihre Detailseite.

Das Formular filtert, ohne dass Skript nötig ist (es sendet eine normale Anfrage, die Adresse lässt sich speichern):

| Feld | Werte |
| --- | --- |
| Art | Nachrichten, Meldungen |
| Quelle | Chat, Meldungen, Postfächer der Module |
| Modul | ein Postfach, das Sie sehen dürfen |
| Status | Gelesen, Ungelesen |
| Von / Bis | Tage, einschließlich; ein Datum in der Zukunft gilt als heute, liegt „Von" nach „Bis", tauschen beide die Plätze |

Unbekannte Werte in der Adresse werden ignoriert. „Ungelesen" heißt: neuer als Ihr Lesestand der jeweiligen Quelle (bei
Postfächern zusätzlich: die Zeile war noch nicht geöffnet).

## Was Sie sehen

Dieselben Regeln wie auf den Seiten dahinter, keine zweiten:

- **Chat** nur mit dem Recht zum Chatten; eigene Nachrichten fehlen.
- **Meldungen:** der Betreuer sieht jeden Wechsel mit Rohbefund; alle anderen nur kundensichtbare im Klartext.
- **Postfächer:** nur Module, die Sie öffnen dürfen. Ein Betreuer sieht ein Fachmodul erst, wenn der Betriebs-Admin es
  freigegeben hat.
- **Modul-Update verfügbar:** wer Module installieren darf, sieht eine neue Version eines Moduls 7 Tage lang unter den
  Meldungen (Quelle „Meldungen“, Herkunft „Meldung“); der Eintrag nennt Modul und Version und führt auf Verwaltung → Updates, Reiter Module.
- **Meldungen der Module** (seit Cockpit 2.1): ein Modul meldet etwas, das Aufmerksamkeit braucht, etwa „Neue Idee:
  Dark Mode" oder eine Störung im Abgleich. Sie stehen 7 Tage unter den Meldungen der Glocke und auf dieser Seite (Art
  „Meldung", Herkunft der Name des Moduls) und führen auf die Seite des Moduls. Eine Meldung an Sie persönlich sehen nur
  Sie; eine allgemeine sieht jeder, der das Modul öffnen darf und, wenn die Meldung es verlangt, das passende Recht hat.
  Gelesen werden sie mit den Meldungen. Reine Informationen eines Moduls erscheinen hier nicht, nur in den Kanälen und
  auf den Wegen, die Sie unter „Mein Konto" gewählt haben.

Alles wird als Text angezeigt, nichts darin wird zum Link.

## Grenzen

Die Meldungen werden aus den jüngsten 200 Wechseln gefiltert, jedes Postfach aus seinen jüngsten 200 Zeilen, die Meldungen
der Module aus den jüngsten 200 der letzten 7 Tage. Wer weiter
zurück sucht, findet es auf der Seite der Quelle. Die Tage von „Von" und „Bis" gelten in UTC.

Getestet in `test/benachrichtigungen.test.ts` (Filter), `test/benachrichtigungen-datenbank.test.ts` (Liste, Filter,
Lesestand, Sichten, Seite) und `test/posteingang.test.ts` (Glocke, Reiter), Meldungen der Module in `test/glocke-modulereignis-datenbank.test.ts`.
