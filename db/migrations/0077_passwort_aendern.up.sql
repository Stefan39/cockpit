-- COPI-269: Das eigene Passwort ändern (`/sicherheit/passwort`), nach einer frischen Bestätigung durch einen vorhandenen
-- Faktor. Neu ist nur die Protokollart; das Passwort selbst steht wie bisher in `account.password` (Argon2id).
INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('passwort_geaendert')
ON CONFLICT (art) DO NOTHING;
