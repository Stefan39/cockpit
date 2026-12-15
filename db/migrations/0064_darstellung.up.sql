-- Cockpit 2.0, Etappe 2a (COPI-259): Hell, Dunkel oder System je Instanz und je Nutzer. Bisher hing die Wahl nur am Browser
-- (Cookie); jetzt gibt es zwei Tabellen, die nur angehängt werden (Vorlage 0050, zuletzt 0062):
--
--   1. `cockpit.darstellung_standard`: der Standard der Instanz für Nutzer ohne eigene Wahl.
--   2. `cockpit.konto_darstellung`: die eigene Wahl eines Nutzers, auf jedem Gerät. `system` ist eine Wahl: sie folgt dem
--      Gerät und schlägt den Standard der Instanz.
--
-- Je Instanz bzw. je Nutzer gilt die jüngste Zeile, jede ältere bleibt als Nachweis (nie löschen, 0025).

CREATE TABLE "cockpit"."darstellung_standard" (
    id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    modus       text        NOT NULL,
    gesetzt_von text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    gesetzt_am  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT darstellung_standard_modus CHECK (modus IN ('hell', 'dunkel', 'system'))
);

CREATE TABLE "cockpit"."konto_darstellung" (
    id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    benutzer_id text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    modus       text        NOT NULL,
    gesetzt_am  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT konto_darstellung_modus CHECK (modus IN ('hell', 'dunkel', 'system'))
);

CREATE INDEX "konto_darstellung_juengste" ON "cockpit"."konto_darstellung" (benutzer_id, id DESC);

CREATE FUNCTION "cockpit"."darstellung_bleibt"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'darstellung_bleibt: Eine Darstellungs-Wahl wird nie geaendert, eine neue Wahl ist eine neue Zeile';
END;
$$;

CREATE TRIGGER "darstellung_standard_nur_neu" BEFORE UPDATE ON "cockpit"."darstellung_standard"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."darstellung_bleibt"();
CREATE TRIGGER "darstellung_standard_nie_loeschen" BEFORE DELETE ON "cockpit"."darstellung_standard"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "konto_darstellung_nur_neu" BEFORE UPDATE ON "cockpit"."konto_darstellung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."darstellung_bleibt"();
CREATE TRIGGER "konto_darstellung_nie_loeschen" BEFORE DELETE ON "cockpit"."konto_darstellung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
