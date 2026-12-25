-- COPI-261: warum ein Modul nicht geladen ist, für den Installer lesbar (`module/code/meldung-speicher.ts`). `anmeldung`: die Datenbank
-- lehnt die Anmeldung als `<schema>_code` ab; dann vergibt er einmal ein neues Passwort. Alles andere steht nur in `grund`.
ALTER TABLE "cockpit"."modul_code_meldung"
    ADD COLUMN grund_art text,
    ADD CONSTRAINT modul_code_meldung_grund_art_wert CHECK (grund_art IN ('anmeldung')),
    ADD CONSTRAINT modul_code_meldung_grund_art_nur_gescheitert CHECK (grund_art IS NULL OR status IS NOT DISTINCT FROM 'gescheitert');
