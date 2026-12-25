-- COPI-261: die Protokollart der Kern-API für Modulcode (`protokoll`).
INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('modul_meldung')
ON CONFLICT (art) DO NOTHING;
