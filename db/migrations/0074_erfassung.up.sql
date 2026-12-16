-- COPI-260 (E3): Der Eingriff „Erfassen“ — ein Mensch legt im Cockpit einen neuen Eintrag an (etwa eine Idee), der Agent
-- des Moduls holt ihn ab (`GET /intern/vorgaenge/erfassungen`), schreibt ihn in sein eigenes Schema und quittiert mit der
-- Vorgangs-ID (`POST /intern/vorgaenge/erfassungen/:id/uebernommen`). Das Cockpit schreibt dafür nie in die Fachtabelle.
--
-- `werte` hält nur die im Block deklarierten Felder als Zeichenketten (geprüft im Server, hier nur: ein Objekt). Nach der
-- Anlage ändert sich die Zeile nie, außer einmal die Übernahme (`uebernommen_am` + `vorgang_id`) oder einmal das Verwerfen
-- durch einen Betriebs-Admin (`geloescht_am` + `geloescht_von`), nie beides — nie löschen (0025), kein CASCADE.
CREATE TABLE "cockpit"."erfassung" (
    id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    modul_kennung  text        NOT NULL,
    werte          jsonb       NOT NULL,
    erfasst_von    text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    erfasst_am     timestamptz NOT NULL DEFAULT now(),
    uebernommen_am timestamptz,
    vorgang_id     text,
    geloescht_am   timestamptz,
    geloescht_von  text        REFERENCES "cockpit"."user" ("id"),
    CONSTRAINT erfassung_modul_form CHECK (modul_kennung ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT erfassung_werte_objekt CHECK (jsonb_typeof(werte) = 'object'),
    CONSTRAINT erfassung_uebernahme_vollstaendig CHECK ((uebernommen_am IS NULL) = (vorgang_id IS NULL)),
    CONSTRAINT erfassung_vorgang_laenge CHECK (vorgang_id IS NULL OR char_length(vorgang_id) BETWEEN 1 AND 200),
    CONSTRAINT erfassung_verworfen_vollstaendig CHECK ((geloescht_am IS NULL) = (geloescht_von IS NULL))
);

-- Die offenen Erfassungen eines Moduls (Agent: älteste zuerst; Kasten der Modulseite: je Konto).
CREATE INDEX "erfassung_offen" ON "cockpit"."erfassung" (modul_kennung, id)
    WHERE uebernommen_am IS NULL AND geloescht_am IS NULL;

CREATE FUNCTION "cockpit"."erfassung_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF (NEW."id", NEW."modul_kennung", NEW."werte", NEW."erfasst_von", NEW."erfasst_am")
       IS DISTINCT FROM (OLD."id", OLD."modul_kennung", OLD."werte", OLD."erfasst_von", OLD."erfasst_am")
       OR (OLD."uebernommen_am" IS NOT NULL
           AND (NEW."uebernommen_am", NEW."vorgang_id") IS DISTINCT FROM (OLD."uebernommen_am", OLD."vorgang_id"))
       OR (OLD."geloescht_am" IS NOT NULL
           AND (NEW."geloescht_am", NEW."geloescht_von") IS DISTINCT FROM (OLD."geloescht_am", OLD."geloescht_von"))
       -- Übernehmen und Verwerfen schließen sich aus: eine verworfene ist nicht mehr übernehmbar, eine übernommene nicht
       -- mehr verwerfbar (der Server prüft beides schon im UPDATE; die Datenbank hält es auch gegen Hand-SQL).
       OR (NEW."uebernommen_am" IS NOT NULL AND NEW."geloescht_am" IS NOT NULL)
    THEN
        RAISE EXCEPTION 'erfassung_unveraenderlich: Eine Erfassung steht fest; uebernommen oder verworfen wird sie genau einmal, nie beides';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "erfassung_unveraenderlich" BEFORE UPDATE ON "cockpit"."erfassung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."erfassung_pruefen"();

CREATE TRIGGER "erfassung_nie_loeschen" BEFORE DELETE ON "cockpit"."erfassung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('erfassung_angelegt'), ('erfassung_uebernommen'), ('erfassung_verworfen')
ON CONFLICT (art) DO NOTHING;

-- E5: das Recht für Modul-Agenten, im Cockpit etwas auszulösen (Erfassung quittieren). In einem Befehl ersetzt, damit die
-- Bedingung nie fehlt.
ALTER TABLE "cockpit"."api_token"
    DROP CONSTRAINT "api_token_scopes_bekannt",
    ADD CONSTRAINT "api_token_scopes_bekannt" CHECK (
        cardinality(scopes) > 0
        AND scopes <@ ARRAY['befund_schreiben', 'agenten_schreiben', 'eingriff_verwalten', 'chat_antworten', 'zustand_lesen', 'vorgang_lesen', 'verbrauch_schreiben', 'verbrauch_lesen', 'pipeline_verwalten', 'modul_schreiben']::text[]
    );
