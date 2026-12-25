-- Nimmt 0084 zurück. Gibt es schon Meldungen, bleibt die Art bestehen: das Protokoll wird nie geändert.
DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art = 'modul_meldung'
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
