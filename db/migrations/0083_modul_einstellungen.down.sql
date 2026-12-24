-- Nimmt 0083 zurück. Einstellungen, Vorlagen und der Stand der Quellen gehen verloren — ein Werkzeug für die Entwicklung,
-- kein Weg im Betrieb. Gebundene Token werden widerrufen: ohne die Spalten gälten sie für alle Module.
UPDATE "cockpit"."api_token" SET "widerrufen_am" = now() WHERE "modul_kennung" IS NOT NULL AND "widerrufen_am" IS NULL;

CREATE OR REPLACE FUNCTION "cockpit"."api_token_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."name" IS DISTINCT FROM OLD."name"
       OR NEW."token_hash" IS DISTINCT FROM OLD."token_hash"
       OR NEW."scopes" IS DISTINCT FROM OLD."scopes"
       OR NEW."erzeugt_am" IS DISTINCT FROM OLD."erzeugt_am"
    THEN
        RAISE EXCEPTION 'api_token_unveraenderlich: Name, Hash, Rechte und Erzeugungszeitpunkt stehen fest; fuer andere Rechte gibt es einen neuen Zugang';
    END IF;

    IF OLD."widerrufen_am" IS NOT NULL AND NEW."widerrufen_am" IS DISTINCT FROM OLD."widerrufen_am" THEN
        RAISE EXCEPTION 'api_token_widerruf_bleibt: Ein widerrufener Zugang wird nie wieder gueltig';
    END IF;

    RETURN NEW;
END;
$$;

ALTER TABLE "cockpit"."api_token"
    DROP CONSTRAINT "api_token_bindung_paarweise",
    DROP CONSTRAINT "api_token_modul_form",
    DROP CONSTRAINT "api_token_agent_form",
    DROP COLUMN "modul_kennung",
    DROP COLUMN "agent_kennung",
    DROP COLUMN "zuletzt_benutzt_am";

DROP TABLE "cockpit"."modul_einstellung";
DROP TABLE "cockpit"."modul_vorlage";
DROP TABLE "cockpit"."modul_quelle_stand";
DROP FUNCTION "cockpit"."modul_ablage_nur_anhaengen"();

DROP INDEX "cockpit"."ereignis_glocke_modul";
CREATE INDEX "ereignis_glocke_modul" ON "cockpit"."ereignis" (ausgeloest_am DESC, id DESC)
    WHERE schluessel NOT LIKE 'kern.%' AND schwere IN ('achtung', 'stoerung');

DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art IN ('modul_einstellung_geaendert', 'modul_pruefung_angefordert')
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
