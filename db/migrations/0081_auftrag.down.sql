-- Nimmt 0081 zurück. Alle Aufträge gehen verloren — ein Werkzeug für die Entwicklung, kein Weg im Betrieb (wie 0074).
-- Die Protokollarten nur, soweit kein Eintrag sie nutzt (0019).
DROP TABLE "cockpit"."auftrag";
DROP FUNCTION "cockpit"."auftrag_pruefen"();

DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art IN ('auftrag_angelegt', 'auftrag_zurueckgezogen', 'auftrag_angenommen', 'auftrag_erledigt')
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
