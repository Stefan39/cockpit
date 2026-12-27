-- Nimmt 0092 zurück: die Protokollarten ohne Einträge. Genutzte Arten bleiben stehen.
DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art IN ('einladung_zurueckgezogen', 'sitzungen_beendet')
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
