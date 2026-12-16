-- Cockpit 2.0, Etappe 2b (COPI-259, E4): weitere Betreuer-Personen mit Ablauf und Sperre.
--
--   1. `user.betreuer_art` (`haupt` oder `weitere`): wer die Rolle `betreuer` hat, trägt genau eine Art. Bisherige Betreuer
--      sind der Hauptbetreuer. Ein Trigger leitet die Art ab (`betreuer` ohne Angabe = `haupt`, jede andere Rolle = keine), damit
--      jeder Weg, der die Rolle setzt, die Bedingung `user_betreuer_art_passt` einhält.
--   2. Der eindeutige Index gilt nur noch für den Hauptbetreuer (`user_hoechstens_ein_hauptbetreuer`); weitere Betreuer
--      gibt es beliebig viele.
--   3. `cockpit.betreuer_person`: Ablauf und Sperre einer Person. Nie gelöscht; gesperrt wird einmal (`gesperrt_am/von`),
--      der Ablauf ändert sich nur, solange die Person nicht gesperrt ist (Übergabe: wer Hauptbetreuer wird, verliert ihn).
--   4. Der Schutz „ein aktivierter Betreuer bleibt bestehen" (0008) lässt die Herabstufung eines weiteren Betreuers zu; der
--      Hauptbetreuer bleibt geschützt.
--   5. Die Einladung kennt die Rolle `betreuer` und trägt dafür den Ablauf der künftigen Person (`gueltig_bis`).
--   6. Protokollarten `betreuer_eingeladen` und `betreuer_gesperrt`.

ALTER TABLE "cockpit"."user" ADD COLUMN "betreuer_art" text NULL;

UPDATE "cockpit"."user" SET "betreuer_art" = 'haupt' WHERE "rolle" = 'betreuer';

ALTER TABLE "cockpit"."user"
    ADD CONSTRAINT "user_betreuer_art_bekannt" CHECK ("betreuer_art" IN ('haupt', 'weitere')),
    ADD CONSTRAINT "user_betreuer_art_passt" CHECK (("rolle" = 'betreuer') = ("betreuer_art" IS NOT NULL));

CREATE FUNCTION "cockpit"."user_betreuer_art_ableiten"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."rolle" = 'betreuer' THEN
        NEW."betreuer_art" := coalesce(NEW."betreuer_art", 'haupt');
    ELSE
        NEW."betreuer_art" := NULL;
    END IF;
    RETURN NEW;
END;
$$;

-- Der Name sortiert vor `user_betreuer_bleibt_bestehen`: dieser Trigger sieht schon die abgeleitete Art.
CREATE TRIGGER "user_betreuer_art_ableiten"
    BEFORE INSERT OR UPDATE OF "rolle", "betreuer_art" ON "cockpit"."user"
    FOR EACH ROW
    EXECUTE FUNCTION "cockpit"."user_betreuer_art_ableiten"();

DROP INDEX "cockpit"."user_hoechstens_ein_betreuer";
CREATE UNIQUE INDEX "user_hoechstens_ein_hauptbetreuer"
    ON "cockpit"."user" ("rolle")
    WHERE "betreuer_art" = 'haupt';

-- Der Schutz gilt dem aktivierten Hauptbetreuer: weder löschen noch herabstufen (Rolle oder Art ändern) noch deaktivieren.
-- Ein weiterer Betreuer darf herabgestuft werden; löschen und deaktivieren darf man auch ihn nicht. Der Trigger feuert jetzt
-- auch auf `betreuer_art`, sonst ließe sich der Hauptbetreuer in zwei Schritten (erst zum weiteren, dann herab) entfernen.
CREATE OR REPLACE FUNCTION "cockpit"."betreuer_bleibt_bestehen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."rolle" = 'betreuer'
       AND OLD."aktiviert_am" IS NOT NULL
       AND coalesce(current_setting('cockpit.betreuer_aenderung', true), '') <> 'ja'
       AND (TG_OP = 'DELETE'
            OR NEW."aktiviert_am" IS NULL
            OR (OLD."betreuer_art" = 'haupt'
                AND (NEW."rolle" IS DISTINCT FROM 'betreuer' OR NEW."betreuer_art" IS DISTINCT FROM 'haupt')))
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
    BEFORE DELETE OR UPDATE OF "rolle", "aktiviert_am", "betreuer_art" ON "cockpit"."user"
    FOR EACH ROW
    EXECUTE FUNCTION "cockpit"."betreuer_bleibt_bestehen"();

CREATE TABLE "cockpit"."betreuer_person" (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    benutzer_id   text        NOT NULL UNIQUE REFERENCES "cockpit"."user" ("id"),
    eingeladen_von text       NOT NULL REFERENCES "cockpit"."user" ("id"),
    gueltig_bis   timestamptz NULL,
    gesperrt_am   timestamptz NULL,
    gesperrt_von  text        NULL REFERENCES "cockpit"."user" ("id"),
    angelegt_am   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT betreuer_person_sperre_paarweise CHECK ((gesperrt_am IS NULL) = (gesperrt_von IS NULL))
);

CREATE FUNCTION "cockpit"."betreuer_person_nur_sperre"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.benutzer_id IS DISTINCT FROM OLD.benutzer_id
        OR NEW.eingeladen_von IS DISTINCT FROM OLD.eingeladen_von
        OR NEW.angelegt_am IS DISTINCT FROM OLD.angelegt_am
        OR (OLD.gesperrt_am IS NOT NULL
            AND (NEW.gesperrt_am IS DISTINCT FROM OLD.gesperrt_am
                 OR NEW.gesperrt_von IS DISTINCT FROM OLD.gesperrt_von
                 OR NEW.gueltig_bis IS DISTINCT FROM OLD.gueltig_bis)) THEN
        RAISE EXCEPTION 'betreuer_person_nur_sperre: An einer Betreuer-Person aendert sich nur der Ablauf, solange sie nicht gesperrt ist, und die Sperre einmal';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "betreuer_person_nur_sperre" BEFORE UPDATE ON "cockpit"."betreuer_person"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."betreuer_person_nur_sperre"();
CREATE TRIGGER "betreuer_person_nie_loeschen" BEFORE DELETE ON "cockpit"."betreuer_person"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

ALTER TABLE "cockpit"."einladung" DROP CONSTRAINT "einladung_rolle_vergebbar";
ALTER TABLE "cockpit"."einladung"
    ADD CONSTRAINT "einladung_rolle_vergebbar" CHECK ("rolle" IN ('betriebs_admin', 'betrieb_mitarbeiter', 'betreuer')),
    ADD COLUMN "gueltig_bis" timestamptz NULL,
    ADD CONSTRAINT "einladung_gueltig_bis_nur_betreuer" CHECK ("gueltig_bis" IS NULL OR "rolle" = 'betreuer');

INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('betreuer_eingeladen'), ('betreuer_gesperrt')
ON CONFLICT (art) DO NOTHING;
