-- COPI-260: Aufträge zwischen Modulen — ein Mensch beauftragt an einer Zeile des einen Moduls die Fähigkeit eines anderen (etwa
-- „Ticket erzeugen“ an einer Idee). Der Agent des Zielmoduls holt den Auftrag ab (`GET /intern/vorgaenge/auftraege?an=`), nimmt
-- ihn an und meldet Schlüssel und Link. Das Cockpit schreibt dafür nie in eine Fachtabelle.
--
-- `inhalt` ist der Stand der Zeile beim Klick, `domains` die Liste des Blocks beim Klick: gegen sie prüft der Server den Link des
-- Ergebnisses. Der Weg geht nur vorwärts: offen → angenommen → erledigt, oder offen → zurückgezogen (`geloescht_am` +
-- `geloescht_von`) — nie löschen (0025), kein CASCADE. Ein erledigter Auftrag verhindert einen zweiten an derselben Zeile.
CREATE TABLE "cockpit"."auftrag" (
    id                  bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    von_modul           text        NOT NULL,
    vorgang_id          text        NOT NULL,
    kennung             text        NOT NULL,
    an_modul            text        NOT NULL,
    faehigkeit          text        NOT NULL,
    inhalt              jsonb       NOT NULL,
    domains             text[]      NOT NULL,
    beauftragt_von      text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    beauftragt_am       timestamptz NOT NULL DEFAULT now(),
    angenommen_am       timestamptz,
    erledigt_am         timestamptz,
    ergebnis_schluessel text,
    ergebnis_url        text,
    geloescht_am        timestamptz,
    geloescht_von       text        REFERENCES "cockpit"."user" ("id"),
    CONSTRAINT auftrag_kennungen_form CHECK (
        von_modul ~ '^[a-z0-9][a-z0-9-]{0,62}$' AND kennung ~ '^[a-z0-9][a-z0-9-]{0,62}$'
        AND an_modul ~ '^[a-z0-9][a-z0-9-]{0,62}$' AND faehigkeit ~ '^[a-z0-9][a-z0-9-]{0,62}$'
    ),
    CONSTRAINT auftrag_vorgang_laenge CHECK (char_length(vorgang_id) BETWEEN 1 AND 200),
    -- `IS TRUE`: ein fehlendes Feld ergäbe NULL, und eine Bedingung mit NULL gilt als erfüllt.
    CONSTRAINT auftrag_inhalt_form CHECK ((
        jsonb_typeof(inhalt -> 'titel') = 'string' AND char_length(inhalt ->> 'titel') BETWEEN 1 AND 200
        AND jsonb_typeof(inhalt -> 'beschreibung') IN ('string', 'null')
        AND char_length(COALESCE(inhalt ->> 'beschreibung', '')) <= 10000
    ) IS TRUE),
    CONSTRAINT auftrag_domains_vorhanden CHECK (cardinality(domains) > 0),
    CONSTRAINT auftrag_ergebnis_vollstaendig CHECK (
        (erledigt_am IS NULL) = (ergebnis_schluessel IS NULL) AND (erledigt_am IS NULL) = (ergebnis_url IS NULL)
    ),
    CONSTRAINT auftrag_ergebnis_laenge CHECK (char_length(ergebnis_schluessel) BETWEEN 1 AND 60 AND char_length(ergebnis_url) <= 2000),
    CONSTRAINT auftrag_ergebnis_https CHECK (ergebnis_url ~ '^https://'),
    CONSTRAINT auftrag_zurueckgezogen_vollstaendig CHECK ((geloescht_am IS NULL) = (geloescht_von IS NULL))
);

-- Höchstens ein lebender Auftrag je Zeile und Kennung: von zwei gleichzeitigen Klicks gewinnt einer.
CREATE UNIQUE INDEX "auftrag_ein_lebender" ON "cockpit"."auftrag" (von_modul, vorgang_id, kennung) WHERE geloescht_am IS NULL;

-- Was der Agent abholt (älteste zuerst) und was der Agent des beauftragenden Moduls liest (jüngste zuerst).
CREATE INDEX "auftrag_unerledigt" ON "cockpit"."auftrag" (an_modul, id) WHERE erledigt_am IS NULL AND geloescht_am IS NULL;
CREATE INDEX "auftrag_erledigt" ON "cockpit"."auftrag" (von_modul, erledigt_am DESC, id DESC) WHERE erledigt_am IS NOT NULL;

CREATE FUNCTION "cockpit"."auftrag_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."angenommen_am" IS NOT NULL OR NEW."erledigt_am" IS NOT NULL OR NEW."geloescht_am" IS NOT NULL THEN
            RAISE EXCEPTION 'auftrag_uebergang: Ein Auftrag beginnt offen';
        END IF;
        RETURN NEW;
    END IF;
    IF (NEW."id", NEW."von_modul", NEW."vorgang_id", NEW."kennung", NEW."an_modul", NEW."faehigkeit", NEW."inhalt", NEW."domains", NEW."beauftragt_von", NEW."beauftragt_am")
       IS DISTINCT FROM (OLD."id", OLD."von_modul", OLD."vorgang_id", OLD."kennung", OLD."an_modul", OLD."faehigkeit", OLD."inhalt", OLD."domains", OLD."beauftragt_von", OLD."beauftragt_am")
    THEN
        RAISE EXCEPTION 'auftrag_unveraenderlich: Der Inhalt eines Auftrags steht seit dem Klick fest';
    END IF;
    IF (OLD."angenommen_am" IS NOT NULL AND NEW."angenommen_am" IS DISTINCT FROM OLD."angenommen_am")
       OR (OLD."erledigt_am" IS NOT NULL
           AND (NEW."erledigt_am", NEW."ergebnis_schluessel", NEW."ergebnis_url") IS DISTINCT FROM (OLD."erledigt_am", OLD."ergebnis_schluessel", OLD."ergebnis_url"))
       OR (OLD."geloescht_am" IS NOT NULL
           AND (NEW."geloescht_am", NEW."geloescht_von") IS DISTINCT FROM (OLD."geloescht_am", OLD."geloescht_von"))
       -- Erledigt wird nur, was vorher (in einem eigenen Schritt) angenommen war.
       OR (NEW."erledigt_am" IS NOT NULL AND OLD."angenommen_am" IS NULL)
       -- Zurückgezogen und angenommen schließen sich aus.
       OR (NEW."geloescht_am" IS NOT NULL AND NEW."angenommen_am" IS NOT NULL)
    THEN
        RAISE EXCEPTION 'auftrag_uebergang: offen, angenommen, erledigt — nur vorwaerts; zurueckgezogen wird nur ein offener Auftrag';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "auftrag_uebergaenge" BEFORE INSERT OR UPDATE ON "cockpit"."auftrag"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."auftrag_pruefen"();

CREATE TRIGGER "auftrag_nie_loeschen" BEFORE DELETE ON "cockpit"."auftrag"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('auftrag_angelegt'), ('auftrag_zurueckgezogen'), ('auftrag_angenommen'), ('auftrag_erledigt')
ON CONFLICT (art) DO NOTHING;
