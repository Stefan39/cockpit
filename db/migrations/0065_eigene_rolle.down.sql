-- Nimmt 0065 zurück: die eigenen Rollen und ihre Vergaben gehen verloren — ein Werkzeug für die Entwicklung, kein Weg im
-- Betrieb (wie 0050 und 0062). Die Protokollarten nur, soweit kein Eintrag sie nutzt (0019).
DROP TRIGGER "user_betreuer_ohne_eigene_rolle" ON "cockpit"."user";
DROP FUNCTION "cockpit"."user_betreuer_ohne_eigene_rolle"();
DROP TABLE "cockpit"."konto_eigene_rolle";
DROP TABLE "cockpit"."eigene_rolle_stand";
DROP TABLE "cockpit"."eigene_rolle";
DROP FUNCTION "cockpit"."konto_eigene_rolle_kein_betreuer"();
DROP FUNCTION "cockpit"."konto_eigene_rolle_nur_entzug"();
DROP FUNCTION "cockpit"."eigene_rolle_nur_loeschen"();
DROP FUNCTION "cockpit"."eigene_rolle_stand_bleibt"();

DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art IN ('eigene_rolle_geaendert', 'eigene_rolle_vergeben', 'eigene_rolle_entzogen')
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
