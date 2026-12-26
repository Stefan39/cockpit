# Posteingang und Benachrichtigungen: Umsetzung

[Zurück zum Handbuch](../../README.md)

Der Posteingang oben rechts (im Code und in älteren Texten „Glocke“) und die Seite `/benachrichtigungen` zeigen dieselben
Quellen mit denselben Regeln wie die Seiten dahinter.

## Posteingang

- Die Zahl am Symbol zählt alles Ungelesene und jede offene Freigabe, über 99 steht „99+“. Die Zahl im Reiter ist das Ungelesene dort.
- Ungelesenes steht oben, darunter die jüngsten gelesenen Einträge. Ohne Ungelesenes zeigt der Posteingang die letzten Einträge.
- Die Reiter erscheinen, sobald das Skript geladen ist; mit den Pfeiltasten wechselt man zwischen ihnen.
- Die gelesenen Einträge lädt der Posteingang erst beim Öffnen; bis dahin enthält die Seite nur das Ungelesene.
- Esc schließt nur das oberste Element: ist der Posteingang offen, schließt es ihn und lässt die Navigation stehen.
- „Alle als gelesen“ setzt den Lesestand für Chat, Meldungen und alle sichtbaren Postfächer. Sonst markiert nur das Öffnen der
  jeweiligen Seite etwas als gelesen, nie die Seite Benachrichtigungen.

## Die Seite Benachrichtigungen

Eine Liste, neueste zuerst, höchstens 100 Einträge. Jede Zeile zeigt Titel, Art („Nachricht“ oder „Meldung“), Herkunft und Zeit und
führt aufs Ziel: Chat-Nachrichten in den Chat, Meldungen auf die Seite Meldungen, Mails und andere Zeilen auf ihre Detailseite.

Das Formular filtert ohne Skript (GET, die Adresse lässt sich speichern). Unbekannte Werte in der Adresse werden ignoriert. Ein Datum
in der Zukunft gilt als heute; liegt „Von“ nach „Bis“, tauschen beide die Plätze. „Ungelesen“ heißt: neuer als der Lesestand der
jeweiligen Quelle, bei Postfächern zusätzlich: die Zeile war noch nicht geöffnet.

## Wer was sieht

- **Chat** nur mit dem Recht zum Chatten; eigene Nachrichten fehlen.
- **Meldungen:** der Betreuer sieht jeden Wechsel mit Rohbefund; alle anderen nur kundensichtbare im Klartext.
- **Postfächer:** nur Module, die das Konto öffnen darf. Ein Betreuer sieht ein Fachmodul erst, wenn der Betriebs-Admin es
  freigegeben hat.
- **Modul-Update verfügbar:** wer Module installieren darf, sieht eine neue Version eines Moduls 7 Tage lang unter den
  Meldungen (Quelle „Meldungen“, Herkunft „Meldung“); der Eintrag nennt Modul und Version und führt auf Verwaltung → Updates, Reiter Module.
- **Meldungen der Module** (seit Cockpit 2.1): ein Modul meldet etwas, das Aufmerksamkeit braucht, etwa „Neue Idee:
  Dark Mode" oder eine Störung im Abgleich. Sie stehen 7 Tage unter den Meldungen des Posteingangs und auf dieser Seite (Art
  „Meldung", Herkunft der Name des Moduls) und führen auf die Seite des Moduls. Eine Meldung an ein Konto sieht nur
  dieses; eine allgemeine sieht jeder, der das Modul öffnen darf und, wenn die Meldung es verlangt, das passende Recht hat.
  Gelesen werden sie mit den Meldungen. Reine Informationen eines Moduls erscheinen hier nicht, nur in den Kanälen und
  auf den Wegen, die das Konto unter „Mein Konto" gewählt hat.

Alles wird als Text angezeigt, nichts darin wird zum Link.

## Grenzen

Die Meldungen werden aus den jüngsten 200 Wechseln gefiltert, jedes Postfach aus seinen jüngsten 200 Zeilen, die Meldungen
der Module aus den jüngsten 200 der letzten 7 Tage. Wer weiter
zurück sucht, findet es auf der Seite der Quelle. Die Tage von „Von" und „Bis" gelten in UTC.

Getestet in `test/benachrichtigungen.test.ts` (Filter), `test/benachrichtigungen-datenbank.test.ts` (Liste, Filter,
Lesestand, Sichten, Seite) und `test/posteingang.test.ts` (Glocke, Reiter), Meldungen der Module in `test/glocke-modulereignis-datenbank.test.ts`.
