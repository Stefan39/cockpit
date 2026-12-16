# Ereignisse auslösen und speichern

[Zurück zum Handbuch](../README.md) · [Modul-Manifest](../../modul-manifest.md)

Der Kern speichert jedes Ereignis, das er auslöst, und stellt Sicherheitsereignisse per Mail zu. Dieser Stand (Etappe 2b)
löst nur die sechs Ereignisse des Kerns aus; Module lösen Ereignisse **ab Etappe 3** aus, sobald es eine Kern-API dafür gibt.
Kanäle (Slack, Telegram) und der Takt, der offene Zustellungen wiederholt, folgen mit den Kanälen.

## Die sechs Ereignisse des Kerns

| Schlüssel | Schwere | Ausgelöst von | Mail an |
| --- | --- | --- | --- |
| `kern.anmeldung-neu` | sicherheit | abgeschlossene Anmeldung (beide Faktoren), nie bei einer Sitzungserneuerung | das Konto |
| `kern.betreuer-neu` | sicherheit | eingelöste Einladung einer weiteren Betreuer-Person | alle Betriebs-Admins |
| `kern.faktor-geaendert` | sicherheit | Passkey oder Authenticator-App hinzugefügt oder entfernt, neue Ersatzcodes | das Konto |
| `kern.admin-vertretung` | sicherheit | Vertretung erteilt oder beendet (`aktion`), Aktionen der Vertretung (`einladung`, `zuruecksetzen`, `email`), Zugang eines Betriebs-Admins wiederhergestellt (`wiederherstellung`) | erteilt und beendet: die Person und alle Betriebs-Admins; sonst alle Betriebs-Admins |
| `kern.update-verfuegbar` | info | Befund der Versions-Wache mit neuem Cockpit-Ziel, nur beim Wechsel des Ziels | niemand |
| `kern.freigabe-offen` | achtung | Meldung des Runners, die die Zahl offener Freigaben der Pipeline erhöht | niemand |

„Neue Person in der Betreuung" geht nur an die Betriebs-Admins: die Person hat die Einladung eben selbst eingelöst. Ohne
Mailversand (kein SMTP) werden Sicherheitsereignisse nur gespeichert und in der Glocke gezeigt.

## Tabellen (Migration 0068)

- `cockpit.ereignis`: `schluessel` (`<modul>.<kennung>`), `schwere`, `betrifft` (Konto, optional), `daten` (JSON-Objekt),
  `ausgeloest_am`. Nur anhängbar, nie gelöscht.
- `cockpit.ereignis_zustellung`: je Weg und Ziel eine Zeile mit `zustand` (`offen`, `zugestellt`, `fehlgeschlagen`),
  `versuche`, `naechster_versuch_am` und `letzter_fehler`. Nur diese vier Spalten sind änderbar, `zugestellt` ist endgültig.
  Bei `weg = 'mail'` ist `ziel` die **Konto-ID**; die Adresse wird erst bei der Zustellung gelesen.

## Auslösen

```ts
import { ereignisAusloesen } from './ereignisse/ausloesen.js';
const id = await ereignisAusloesen(pool, { schluessel: 'kern.faktor-geaendert', betrifft: kontoId, daten: { art: 'totp_entfernt' } }, katalog);
```

- Gibt die Nummer zurück, oder `undefined`, wenn nichts gespeichert wurde: unbekannter Schlüssel (nicht im Katalog), ungültige
  Daten oder ein Fehler der Datenbank (steht im Log). Die Funktion wirft nie.
- `daten` hält nur Kennungen (Buchstaben, Ziffern, `_`, `-`, höchstens 40 Zeichen), Zahlen und Wahrheitswerte, nie Freitext,
  Adressen oder Geheimnisse; Zeitpunkte als Epoch-Sekunden. Es ist dieselbe Regel wie im Protokoll (`istKennung`).
- Ereignis und Zustellungen entstehen in **einer** Anweisung, also ganz oder gar nicht.
- Im Kern lösen die Stellen über `kernEreignisMelden` aus (`src/ereignisse/melden.ts`): speichern, Zustellungen anlegen und
  sofort versuchen. Daten-Schutz: Wiederherstellungslinks und Token-Mails der Adressänderung bleiben direkte Mails und
  tauchen in keiner dieser Tabellen auf.

## Zustellung per Mail

Nach dem Anlegen versucht `ereignisMailsZustellen` jede offene Mail-Zeile sofort. Der Text wird aus den Daten des Ereignisses
gebaut (`ereignis-mail.ts`), Namen kommen aus den Konten und werden für HTML maskiert. Ein Gerätename eines Passkeys steht
nicht mehr in der Mail (Freitext gehört nicht in die Daten).

| Ausgang | Zeile danach |
| --- | --- |
| Versand gelungen | `zugestellt` |
| Konto gelöscht oder ohne Adresse | `fehlgeschlagen`, `kein-ziel` |
| Kein Text zum Ereignis | `fehlgeschlagen`, `kein-inhalt` |
| Versand scheitert, Versuch 1 bis 2 | `offen`, `versand-fehler`, `naechster_versuch_am` = jetzt + 5 Minuten |
| Versand scheitert, Versuch 3 | `fehlgeschlagen`, `versand-fehler` |

`letzter_fehler` ist ein kurzer Code (die Datenbank erlaubt nur `[a-z0-9-]{1,40}`), nie ein Text des Transports. Eine
gescheiterte Zustellung macht die Handlung nie rückgängig. **Offene Zeilen wiederholt noch niemand:** der Takt dafür, und
die Wege Slack und Telegram, kommen mit den Kanälen (Task 7); `mailZustellen` und `MAIL_VERSUCHE_HOECHSTENS` sind dafür
vorgesehen.

## Glocke

Sicherheitsereignisse des **eigenen** Kontos (`betrifft`) stehen in der Glocke unter den Meldungen (Quelle `kern`, Herkunft
„Sicherheit"): neue Anmeldung, geänderter Faktor, Vertretung erteilt oder beendet. Ungelesen heißt neuer als der Lesestand der
Meldungen (`posteingang_stand`, Quelle `meldungen`); „Alle als gelesen" und die Seite Meldungen rücken ihn vor. In der Ansicht
als Rolle wird nichts geschrieben. `update-verfuegbar` und `freigabe-offen` stehen nicht in der Glocke.
