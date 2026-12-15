-- Nimmt 0064 zurück: die Darstellung hängt wieder allein am Browser (Cookie). Die Wahlen gehen verloren — ein Werkzeug
-- für die Entwicklung, kein Weg im Betrieb (wie 0050 und 0062).
DROP TABLE "cockpit"."konto_darstellung";
DROP TABLE "cockpit"."darstellung_standard";
DROP FUNCTION "cockpit"."darstellung_bleibt"();
