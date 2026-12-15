-- Nimmt 0061 zurück: die Trigger-Funktion aus 0028 kehrt zurück, die Spalte `manifest` samt Inhalt geht verloren.
-- Die Registry leitet danach jedes Manifest wieder aus dem Block ab. Ein Werkzeug für die Entwicklung, kein Weg im Betrieb.
CREATE OR REPLACE FUNCTION "cockpit"."modul_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."kennung" IS DISTINCT FROM OLD."kennung"
       OR NEW."version" IS DISTINCT FROM OLD."version"
       OR NEW."block" IS DISTINCT FROM OLD."block"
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

ALTER TABLE "cockpit"."modul" DROP CONSTRAINT "modul_manifest_objekt", DROP COLUMN "manifest";
