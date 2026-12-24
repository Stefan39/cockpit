-- Nimmt 0082 zurück. Scheitert laut, solange es Installations-Anträge gibt (sie werden nie gelöscht, wie 0040). Prüfungen,
-- das Lebenszeichen des Installers und die Paket-Angaben der Module gehen verloren — ein Werkzeug für die Entwicklung,
-- kein Weg im Betrieb.
DROP TRIGGER "eingriff_installation" ON "cockpit"."eingriff";
DROP FUNCTION "cockpit"."eingriff_installation_pruefen"();

ALTER TABLE "cockpit"."eingriff" DROP CONSTRAINT "eingriff_art_bekannt";
ALTER TABLE "cockpit"."eingriff" ADD CONSTRAINT "eingriff_art_bekannt" CHECK (art IN ('cockpit-image', 'modul'));

ALTER TABLE "cockpit"."eingriff" DROP CONSTRAINT "eingriff_art_passt";
ALTER TABLE "cockpit"."eingriff"
    ADD CONSTRAINT "eingriff_art_passt" CHECK (
        (art = 'cockpit-image'
            AND ziel_digest IS NOT NULL AND digest_vorher IS NOT NULL
            AND modul_kennung IS NULL AND ziel_commit IS NULL AND herkunft_vorher IS NULL)
        OR (art = 'modul'
            AND ziel_digest IS NULL AND digest_vorher IS NULL
            AND modul_kennung ~ '^[a-z0-9][a-z0-9-]{0,62}$'
            AND ziel_commit ~ '^[0-9a-f]{7,40}$'
            AND char_length(herkunft_vorher) BETWEEN 1 AND 500)
    );

ALTER TABLE "cockpit"."eingriff" DROP CONSTRAINT "eingriff_ziel_version_passt";
ALTER TABLE "cockpit"."eingriff"
    ADD CONSTRAINT "eingriff_ziel_version_passt" CHECK (
        (art = 'modul' AND ziel_version IS NULL)
        OR (art = 'cockpit-image' AND (ziel_version IS NOT NULL) = (freigegeben_am IS NOT NULL))
    );

DROP INDEX "cockpit"."eingriff_ein_offener_antrag";
CREATE UNIQUE INDEX "eingriff_ein_offener_antrag"
    ON "cockpit"."eingriff" (art, coalesce(modul_kennung, ''))
    WHERE status IN ('beantragt', 'freigegeben', 'laeuft');

ALTER TABLE "cockpit"."eingriff" DROP COLUMN "pruefung_id";

DROP TABLE "cockpit"."modul_pruefung";
DROP FUNCTION "cockpit"."modul_pruefung_pruefen"();
DROP TABLE "cockpit"."installer";
DROP TABLE "cockpit"."installer_sperre";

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

ALTER TABLE "cockpit"."modul"
    DROP CONSTRAINT "modul_inhalt_summe_form",
    DROP CONSTRAINT "modul_view_schema_eigenes",
    DROP CONSTRAINT "modul_view_schema_nicht_leer",
    DROP COLUMN "paket_version",
    DROP COLUMN "inhalt_summe",
    DROP COLUMN "view_schema";

DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art IN ('modul_pruefung_angefragt', 'modul_installation_beantragt', 'modul_installiert', 'modul_installation_fehlgeschlagen')
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
