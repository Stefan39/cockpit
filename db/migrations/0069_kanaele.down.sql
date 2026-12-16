-- Nimmt 0069 zurück: die Kanäle samt Geheimnissen, Regeln und persönlichen Wege gehen verloren — ein Werkzeug für die Entwicklung,
-- kein Weg im Betrieb (wie 0050, 0065 und 0068). Die Protokollarten nur, soweit kein Eintrag sie nutzt (0019).
DROP TABLE "cockpit"."konto_weg";
DROP TABLE "cockpit"."ereignis_regel";
DROP TABLE "cockpit"."ereignis_kanal";
DROP FUNCTION "cockpit"."ereignis_einstellung_nur_anhaengen"();
DROP FUNCTION "cockpit"."ereignis_kanal_nur_loeschen"();

DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art IN ('kanal_angelegt', 'kanal_entfernt', 'regel_geaendert')
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
