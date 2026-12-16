# Einladungen

[Zurück zum Handbuch](../README.md)

## Einladungen (Epic E2)

Weitere Zugänge entstehen ausschließlich per E-Mail-Einladung; eine
Selbstregistrierung gibt es nicht. Das Formular unter `/einladung` erreicht
nur, wer **angemeldet** ist, einen **aktiven zweiten Faktor** besitzt und laut
„Rollen" jemanden einladen darf (Betreuer, Betriebs-Admin; der Betriebs-Admin auch weitere Betriebs-Admins) — jeder andere
Zustand bekommt dieselbe neutrale 404-Antwort. Die Regel steht an einer Stelle
(`einladbareRollen`/`darfEinladen` in `src/auth/berechtigung.ts`) und wird vor
jeder Route dieses Bereichs erzwungen.

Die Einladung trägt ein Token aus 32 Byte Zufall und die **Rolle** des
Eingeladenen (Spalte `einladung.rolle`, nie `betreuer`); gespeichert wird vom Token
nur der SHA-256-Hash. Sie gilt **3 Stunden** (nicht 24 wie das Erststart-Token), lässt
sich genau einmal einlösen und wird durch eine neue Einladung an dieselbe
Adresse entwertet. Unter `/einladung/<token>` legt die eingeladene Person Name
und Passwort fest; das Konto entsteht mit der Rolle **aus der Einladung**, nie mit einem
Wert aus dem Formular. Ohne Rollenangabe gilt `betrieb_mitarbeiter`.
Anschließend greift dieselbe 2FA-Pflicht wie beim Erststart.

Rollen sind seit Migration `0003_rollen` ein Feld des Benutzers, unbekannte Werte lässt eine
CHECK-Bedingung nicht zu; `0008_betreuer` ergänzt `betreuer`.
