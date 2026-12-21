-- Nimmt 0077 zurück: die Protokollart nur, soweit kein Eintrag sie nutzt (0019).
DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art = 'passwort_geaendert'
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
