-- Cockpit 2.0, Etappe 1 (COPI-258): das Modul-Manifest in der Registry. Ein Modul beschreibt sich künftig in einer
-- `cockpit-modul.yaml` (Gruppe, Menü, Widgets, Rechte, Ereignisse, optional der bisherige `cockpit:`-Block als `ansicht`);
-- das geprüfte Manifest steht als jsonb in der Zeile, neben dem Block.
--
-- Die Spalte ist nullbar: Bestandszeilen (eingespielt vor 1.9.0) tragen kein Manifest, die Registry leitet es
-- zur Laufzeit aus dem Block ab (`manifestAusBlock`) und schreibt nichts nach. So bleibt jede eingespielte Version
-- unverändert, auch die alten.
--
-- Wie `block` ist das Manifest nach dem Einspielen unveränderlich: der Trigger `modul_unveraenderlich` prüft die
-- neue Spalte mit. Löschen verhindert weiter `modul_nie_loeschen` (0025/0028); die Spalte braucht dafür nichts Eigenes.

ALTER TABLE "cockpit"."modul"
    ADD COLUMN "manifest" jsonb NULL,
    ADD CONSTRAINT "modul_manifest_objekt" CHECK ("manifest" IS NULL OR jsonb_typeof("manifest") = 'object');

CREATE OR REPLACE FUNCTION "cockpit"."modul_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."kennung" IS DISTINCT FROM OLD."kennung"
       OR NEW."version" IS DISTINCT FROM OLD."version"
       OR NEW."block" IS DISTINCT FROM OLD."block"
       OR NEW."manifest" IS DISTINCT FROM OLD."manifest"
       OR NEW."block_roh" IS DISTINCT FROM OLD."block_roh"
       OR NEW."pruefsumme" IS DISTINCT FROM OLD."pruefsumme"
       OR NEW."herkunft" IS DISTINCT FROM OLD."herkunft"
       OR NEW."eingespielt_am" IS DISTINCT FROM OLD."eingespielt_am"
       OR NEW."eingespielt_von" IS DISTINCT FROM OLD."eingespielt_von"
    THEN
        RAISE EXCEPTION 'modul_unveraenderlich: Eine eingespielte Version aendert sich nicht; eine neue Version kommt als neue Zeile';
    END IF;
    RETURN NEW;
END;
$$;
