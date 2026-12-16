-- Nimmt 0067 zurück: die Vertretungen gehen verloren — ein Werkzeug für die Entwicklung, kein Weg im Betrieb (wie 0050, 0065
-- und 0066). Die Protokollarten nur, soweit kein Eintrag sie nutzt (0019).
DROP TABLE "cockpit"."admin_vertretung";
DROP FUNCTION "cockpit"."admin_vertretung_nur_beenden"();

DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art IN ('admin_vertretung_erteilt', 'admin_vertretung_beendet')
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
