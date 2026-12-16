-- COPI-260: Die Begründung einer Entscheidung (Option `begruendung: pflicht | moeglich`). Freier Text gehört nicht ins
-- Protokoll (`einzelheiten` kennt nur Kennungen), deshalb eine eigene Tabelle, 1:1 zur Entscheidung.
--
-- Die Begründung entsteht in derselben Transaktion wie die Entscheidung und ändert sich nie; auch eine zurückgenommene
-- Entscheidung behält ihre Begründung als Nachweis (nie löschen, 0025). Kein CASCADE: die Entscheidung selbst wird nie
-- gelöscht.
CREATE TABLE "cockpit"."entscheidung_begruendung" (
    entscheidung_id bigint      PRIMARY KEY REFERENCES "cockpit"."entscheidung" ("id"),
    text            text        NOT NULL,
    angelegt_am     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT entscheidung_begruendung_laenge CHECK (char_length(btrim(text)) BETWEEN 1 AND 2000)
);

CREATE FUNCTION "cockpit"."entscheidung_begruendung_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'entscheidung_begruendung_unveraenderlich: Eine Begruendung steht fest';
END;
$$;

CREATE TRIGGER "entscheidung_begruendung_unveraenderlich" BEFORE UPDATE ON "cockpit"."entscheidung_begruendung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."entscheidung_begruendung_pruefen"();

CREATE TRIGGER "entscheidung_begruendung_nie_loeschen" BEFORE DELETE ON "cockpit"."entscheidung_begruendung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
