-- Nimmt 0091 zurück. Gibt es schon ein Modul ohne ansicht, scheitert das an NOT NULL: seine Zeile wird nie gelöscht oder umgeschrieben.
ALTER TABLE "cockpit"."modul"
    DROP CONSTRAINT modul_paket_mit_block_hat_schema,
    DROP CONSTRAINT modul_view_schema_nur_paket,
    DROP CONSTRAINT modul_block_vorhanden,
    ALTER COLUMN block SET NOT NULL;
