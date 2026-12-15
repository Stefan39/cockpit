-- Nimmt 0062 zurück: die Navigation folgt wieder allein den Manifesten. Die Einstellungen gehen verloren — ein Werkzeug
-- für die Entwicklung, kein Weg im Betrieb (wie 0050).
DROP TABLE "cockpit"."nav_modul_gruppe";
DROP TABLE "cockpit"."nav_gruppe";
DROP FUNCTION "cockpit"."nav_bleibt"();
