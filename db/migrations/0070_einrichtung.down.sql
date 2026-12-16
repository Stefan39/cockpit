-- Nimmt 0070 zurück: die Liste der erledigten Schritte geht verloren; der Assistent beginnt danach von vorn — ein Werkzeug
-- für die Entwicklung, kein Weg im Betrieb (wie 0050, 0065 und 0069).
DROP TABLE "cockpit"."einrichtung_schritt";
DROP FUNCTION "cockpit"."einrichtung_schritt_nur_anhaengen"();
