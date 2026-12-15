-- Cockpit 2.0, Etappe 2a (COPI-259): die Navigation der Oberfläche aus der Registry. Die Gruppen kommen aus den
-- Manifesten der Module; was die Instanz daran ändert, steht in zwei Tabellen, die nur angehängt werden (Vorlage 0050):
--
--   1. `cockpit.nav_gruppe`: Name (NULL = der Name aus dem Manifest), Reihenfolge und Standard „offen" einer Gruppe.
--   2. `cockpit.nav_modul_gruppe`: in welche Gruppe ein Modul gehört, wenn nicht in die des Manifests.
--
-- Je `kennung` bzw. `modul` gilt die jüngste Zeile, jede ältere bleibt als Nachweis (nie löschen, 0025). Eine Zeile zu
-- einer Gruppe oder einem Modul, die es nicht (mehr) gibt, wirkt nicht und bricht nichts.

CREATE TABLE "cockpit"."nav_gruppe" (
    id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kennung        text        NOT NULL,
    name           text        NULL,
    reihenfolge    integer     NOT NULL,
    standard_offen boolean    NOT NULL DEFAULT true,
    gesetzt_von    text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    gesetzt_am     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT nav_gruppe_kennung_form CHECK (kennung ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT nav_gruppe_name_laenge CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 30)
);

CREATE INDEX "nav_gruppe_juengste" ON "cockpit"."nav_gruppe" (kennung, id DESC);

CREATE TABLE "cockpit"."nav_modul_gruppe" (
    id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    modul         text        NOT NULL,
    gruppe        text        NOT NULL,
    gesetzt_von   text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    gesetzt_am    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT nav_modul_gruppe_modul_form CHECK (modul ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT nav_modul_gruppe_gruppe_form CHECK (gruppe ~ '^[a-z0-9][a-z0-9-]{0,62}$')
);

CREATE INDEX "nav_modul_gruppe_juengste" ON "cockpit"."nav_modul_gruppe" (modul, id DESC);

CREATE FUNCTION "cockpit"."nav_bleibt"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'nav_bleibt: Eine Navigations-Einstellung wird nie geaendert, eine neue Einstellung ist eine neue Zeile';
END;
$$;

CREATE TRIGGER "nav_gruppe_nur_neu" BEFORE UPDATE ON "cockpit"."nav_gruppe"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nav_bleibt"();
CREATE TRIGGER "nav_gruppe_nie_loeschen" BEFORE DELETE ON "cockpit"."nav_gruppe"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "nav_modul_gruppe_nur_neu" BEFORE UPDATE ON "cockpit"."nav_modul_gruppe"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nav_bleibt"();
CREATE TRIGGER "nav_modul_gruppe_nie_loeschen" BEFORE DELETE ON "cockpit"."nav_modul_gruppe"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
