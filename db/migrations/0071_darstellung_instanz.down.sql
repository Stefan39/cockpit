-- Nimmt 0071 zurück: die Prüfung kennt „instanz“ nicht mehr. Schon geschriebene Zeilen bleiben (nie löschen, 0025); die
-- Prüfung gilt deshalb nur für neue (`NOT VALID`) — ein Werkzeug für die Entwicklung, kein Weg im Betrieb (wie 0050 und 0070).
ALTER TABLE "cockpit"."konto_darstellung" DROP CONSTRAINT "konto_darstellung_modus";
ALTER TABLE "cockpit"."konto_darstellung" ADD CONSTRAINT "konto_darstellung_modus" CHECK (modus IN ('hell', 'dunkel', 'system')) NOT VALID;
