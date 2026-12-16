-- Nimmt 0072 zurück: die Prüfung kennt den Punkt nicht mehr. Schon geschriebene Zeilen bleiben (nie löschen, 0025); die
-- Prüfung gilt deshalb nur für neue (`NOT VALID`) — ein Werkzeug für die Entwicklung, kein Weg im Betrieb (wie 0050, 0070 und 0071).
ALTER TABLE "cockpit"."nav_modul_gruppe" DROP CONSTRAINT "nav_modul_gruppe_modul_form";
ALTER TABLE "cockpit"."nav_modul_gruppe" ADD CONSTRAINT "nav_modul_gruppe_modul_form" CHECK (modul ~ '^[a-z0-9][a-z0-9-]{0,62}$') NOT VALID;
