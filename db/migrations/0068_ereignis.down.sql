-- Nimmt 0068 zurück: die Ereignisse und Zustellungen gehen verloren — ein Werkzeug für die Entwicklung, kein Weg im Betrieb
-- (wie 0050, 0065, 0066 und 0067).
DROP TABLE "cockpit"."ereignis_zustellung";
DROP TABLE "cockpit"."ereignis";
DROP FUNCTION "cockpit"."ereignis_zustellung_nur_stand"();
DROP FUNCTION "cockpit"."ereignis_nur_anhaengen"();
