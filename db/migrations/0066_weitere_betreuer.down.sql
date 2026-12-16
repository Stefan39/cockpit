-- Nimmt 0066 zurück — ein Werkzeug für die Entwicklung, kein Weg im Betrieb (wie 0050 und 0065). Weitere Betreuer werden
-- Betriebs-Admins, offene Betreuer-Einladungen entwertet. Die Protokollarten bleiben, soweit Einträge sie nutzen (0019).
DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art IN ('betreuer_eingeladen', 'betreuer_gesperrt')
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);

UPDATE "cockpit"."einladung" SET "rolle" = 'betrieb_mitarbeiter', "gueltig_bis" = NULL, "verbraucht_am" = coalesce("verbraucht_am", now())
 WHERE "rolle" = 'betreuer';
ALTER TABLE "cockpit"."einladung" DROP CONSTRAINT "einladung_gueltig_bis_nur_betreuer";
ALTER TABLE "cockpit"."einladung" DROP COLUMN "gueltig_bis";
ALTER TABLE "cockpit"."einladung" DROP CONSTRAINT "einladung_rolle_vergebbar";
ALTER TABLE "cockpit"."einladung"
    ADD CONSTRAINT "einladung_rolle_vergebbar" CHECK ("rolle" IN ('betriebs_admin', 'betrieb_mitarbeiter'));

DROP TABLE "cockpit"."betreuer_person";
DROP FUNCTION "cockpit"."betreuer_person_nur_sperre"();

SELECT set_config('cockpit.betreuer_aenderung', 'ja', false);
UPDATE "cockpit"."user" SET "rolle" = 'betriebs_admin' WHERE "betreuer_art" = 'weitere';
SELECT set_config('cockpit.betreuer_aenderung', '', false);

CREATE OR REPLACE FUNCTION "cockpit"."betreuer_bleibt_bestehen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."rolle" = 'betreuer'
       AND OLD."aktiviert_am" IS NOT NULL
       AND coalesce(current_setting('cockpit.betreuer_aenderung', true), '') <> 'ja'
       AND (TG_OP = 'DELETE'
            OR NEW."rolle" IS DISTINCT FROM 'betreuer'
            OR NEW."aktiviert_am" IS NULL)
    THEN
        RAISE EXCEPTION 'betreuer_bleibt_bestehen: Ein aktivierter Betreuer wird nicht geloescht, herabgestuft oder deaktiviert, ausser in der Uebergabe (cockpit.betreuer_aenderung)';
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER "user_betreuer_bleibt_bestehen" ON "cockpit"."user";
CREATE TRIGGER "user_betreuer_bleibt_bestehen"
    BEFORE DELETE OR UPDATE OF "rolle", "aktiviert_am" ON "cockpit"."user"
    FOR EACH ROW
    EXECUTE FUNCTION "cockpit"."betreuer_bleibt_bestehen"();

DROP INDEX "cockpit"."user_hoechstens_ein_hauptbetreuer";
CREATE UNIQUE INDEX "user_hoechstens_ein_betreuer"
    ON "cockpit"."user" ("rolle")
    WHERE "rolle" = 'betreuer';

DROP TRIGGER "user_betreuer_art_ableiten" ON "cockpit"."user";
DROP FUNCTION "cockpit"."user_betreuer_art_ableiten"();
ALTER TABLE "cockpit"."user" DROP CONSTRAINT "user_betreuer_art_passt";
ALTER TABLE "cockpit"."user" DROP CONSTRAINT "user_betreuer_art_bekannt";
ALTER TABLE "cockpit"."user" DROP COLUMN "betreuer_art";
