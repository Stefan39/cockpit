-- Nimmt 0092 zurück: die Spalte des Ausstellers und die Protokollarten ohne Einträge. Genutzte Arten bleiben stehen.
ALTER TABLE "cockpit"."zugang_wiederherstellung" DROP COLUMN "ausgestellt_von";

DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art IN ('einladung_zurueckgezogen', 'sitzungen_beendet')
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
