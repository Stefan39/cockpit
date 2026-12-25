-- Module mit Code ohne `ansicht` (COPI-261, H5): kein Block, kein Schema, keine Views.
--
-- `block` ist nur dann NULL, wenn ein installiertes Paket ein Manifest mit `code` und ohne `ansicht` hat; `block_roh` hält weiter das
-- Manifest im Wortlaut. Dass ein Modul als Paket installiert ist, sagt ab jetzt `paket_version`, nicht mehr `view_schema`: beide
-- Spalten kamen zusammen (0082), und ein Schema ohne Paket gab es nie; das hält die zweite Bedingung fest.
ALTER TABLE "cockpit"."modul"
    ALTER COLUMN block DROP NOT NULL,
    -- coalesce: eine CHECK-Bedingung, die NULL ergibt, gilt als erfüllt.
    ADD CONSTRAINT modul_block_vorhanden CHECK (block IS NOT NULL
        OR (paket_version IS NOT NULL AND view_schema IS NULL AND coalesce(manifest ? 'code' AND NOT manifest ? 'ansicht', false))),
    ADD CONSTRAINT modul_view_schema_nur_paket CHECK (view_schema IS NULL OR paket_version IS NOT NULL),
    -- Ein Paket mit Block hat eine ansicht und damit ein Schema. Ohne es gälte das Modul trotzdem als installiert (`paket_version`):
    -- Das Cockpit läse seine Views über die Leserolle im Schema cockpit, die dort nichts darf, und das Modul wäre unlesbar.
    ADD CONSTRAINT modul_paket_mit_block_hat_schema CHECK (paket_version IS NULL OR block IS NULL OR view_schema IS NOT NULL);
