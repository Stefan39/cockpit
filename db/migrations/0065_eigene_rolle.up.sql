-- Cockpit 2.0, Etappe 2b (COPI-259, E1/E2): eigene Rollen als Rechte-Bündel. Die Grundrolle bleibt die Spalte `user.rolle`;
-- eine eigene Rolle ergänzt sie um Rechte und sichtbare Module. Drei Tabellen, nie gelöscht (0025, Vorlage 0050):
--
--   1. `cockpit.eigene_rolle`: die Rolle selbst. Gelöscht wird nur markiert (`geloescht_am/von`); eine gelöschte Rolle zählt
--      für niemanden.
--   2. `cockpit.eigene_rolle_stand`: Name, Rechte und Module einer Rolle, nur angehängt. Die jüngste Zeile je Rolle gilt, jede
--      ältere bleibt als Nachweis. `rechte` hält Kernrechte (`einladen`) und Modulrechte (`<modul>.<recht>`).
--   3. `cockpit.konto_eigene_rolle`: wer welche Rolle hat. Nur der Entzug (`entzogen_am/von`) ist änderbar, einmal.
--      **Ein Betreuer bekommt nie eine eigene Rolle** (Trigger): er erreicht Fachmodule nur über die Freigabe des Kunden.
--
-- Dazu die Protokollarten `eigene_rolle_geaendert`, `eigene_rolle_vergeben`, `eigene_rolle_entzogen`.

CREATE TABLE "cockpit"."eigene_rolle" (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    angelegt_von  text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    angelegt_am   timestamptz NOT NULL DEFAULT now(),
    geloescht_am  timestamptz NULL,
    geloescht_von text        NULL REFERENCES "cockpit"."user" ("id"),
    CONSTRAINT eigene_rolle_loeschung_paarweise CHECK ((geloescht_am IS NULL) = (geloescht_von IS NULL))
);

CREATE TABLE "cockpit"."eigene_rolle_stand" (
    id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    rolle_id    bigint      NOT NULL REFERENCES "cockpit"."eigene_rolle" ("id"),
    name        text        NOT NULL,
    rechte      text[]      NOT NULL,
    module      text[]      NOT NULL,
    gesetzt_von text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    gesetzt_am  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT eigene_rolle_stand_name_laenge CHECK (char_length(name) BETWEEN 1 AND 40)
);

CREATE INDEX "eigene_rolle_stand_juengste" ON "cockpit"."eigene_rolle_stand" (rolle_id, id DESC);

CREATE TABLE "cockpit"."konto_eigene_rolle" (
    id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    benutzer_id text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    rolle_id    bigint      NOT NULL REFERENCES "cockpit"."eigene_rolle" ("id"),
    vergeben_von text       NOT NULL REFERENCES "cockpit"."user" ("id"),
    vergeben_am timestamptz NOT NULL DEFAULT now(),
    entzogen_am timestamptz NULL,
    entzogen_von text       NULL REFERENCES "cockpit"."user" ("id"),
    CONSTRAINT konto_eigene_rolle_entzug_paarweise CHECK ((entzogen_am IS NULL) = (entzogen_von IS NULL))
);

CREATE INDEX "konto_eigene_rolle_konto" ON "cockpit"."konto_eigene_rolle" (benutzer_id) WHERE entzogen_am IS NULL;
-- Eine Rolle liegt höchstens einmal offen an einem Konto.
CREATE UNIQUE INDEX "konto_eigene_rolle_offen_einmal" ON "cockpit"."konto_eigene_rolle" (benutzer_id, rolle_id) WHERE entzogen_am IS NULL;

CREATE FUNCTION "cockpit"."eigene_rolle_stand_bleibt"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'eigene_rolle_stand_bleibt: Ein Stand einer eigenen Rolle wird nie geaendert, ein neuer Stand ist eine neue Zeile';
END;
$$;

-- An der Rolle ändert sich nur die Löschmarke, und nur einmal.
CREATE FUNCTION "cockpit"."eigene_rolle_nur_loeschen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.geloescht_am IS NOT NULL
        OR NEW.id IS DISTINCT FROM OLD.id
        OR NEW.angelegt_von IS DISTINCT FROM OLD.angelegt_von
        OR NEW.angelegt_am IS DISTINCT FROM OLD.angelegt_am THEN
        RAISE EXCEPTION 'eigene_rolle_nur_loeschen: An einer eigenen Rolle aendert sich nur die Loeschmarke, und nur einmal';
    END IF;
    RETURN NEW;
END;
$$;

-- An der Vergabe ändert sich nur der Entzug, und nur einmal.
CREATE FUNCTION "cockpit"."konto_eigene_rolle_nur_entzug"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.entzogen_am IS NOT NULL
        OR NEW.id IS DISTINCT FROM OLD.id
        OR NEW.benutzer_id IS DISTINCT FROM OLD.benutzer_id
        OR NEW.rolle_id IS DISTINCT FROM OLD.rolle_id
        OR NEW.vergeben_von IS DISTINCT FROM OLD.vergeben_von
        OR NEW.vergeben_am IS DISTINCT FROM OLD.vergeben_am THEN
        RAISE EXCEPTION 'konto_eigene_rolle_nur_entzug: An einer Vergabe aendert sich nur der Entzug, und nur einmal';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION "cockpit"."konto_eigene_rolle_kein_betreuer"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "cockpit"."user" WHERE id = NEW.benutzer_id AND rolle = 'betreuer') THEN
        RAISE EXCEPTION 'konto_eigene_rolle_kein_betreuer: Ein Betreuer bekommt keine eigene Rolle';
    END IF;
    RETURN NEW;
END;
$$;

-- Die Gegenrichtung: ein Konto mit offener eigener Rolle wird nicht zum Betreuer befördert. Die Übergabe
-- (`betreuerUebergeben`) entzieht die Rollen vorher; ein Weg, der das vergisst, scheitert hier laut.
CREATE FUNCTION "cockpit"."user_betreuer_ohne_eigene_rolle"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.rolle = 'betreuer' AND OLD.rolle IS DISTINCT FROM 'betreuer'
        AND EXISTS (SELECT 1 FROM "cockpit"."konto_eigene_rolle" WHERE benutzer_id = NEW.id AND entzogen_am IS NULL) THEN
        RAISE EXCEPTION 'user_betreuer_ohne_eigene_rolle: Ein Konto mit einer eigenen Rolle wird nicht Betreuer; die Rollen werden vorher entzogen';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "user_betreuer_ohne_eigene_rolle" BEFORE UPDATE OF rolle ON "cockpit"."user"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."user_betreuer_ohne_eigene_rolle"();

CREATE TRIGGER "eigene_rolle_nur_loeschen" BEFORE UPDATE ON "cockpit"."eigene_rolle"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."eigene_rolle_nur_loeschen"();
CREATE TRIGGER "eigene_rolle_nie_loeschen" BEFORE DELETE ON "cockpit"."eigene_rolle"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "eigene_rolle_stand_nur_neu" BEFORE UPDATE ON "cockpit"."eigene_rolle_stand"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."eigene_rolle_stand_bleibt"();
CREATE TRIGGER "eigene_rolle_stand_nie_loeschen" BEFORE DELETE ON "cockpit"."eigene_rolle_stand"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "konto_eigene_rolle_nur_entzug" BEFORE UPDATE ON "cockpit"."konto_eigene_rolle"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."konto_eigene_rolle_nur_entzug"();
CREATE TRIGGER "konto_eigene_rolle_nie_loeschen" BEFORE DELETE ON "cockpit"."konto_eigene_rolle"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "konto_eigene_rolle_kein_betreuer" BEFORE INSERT ON "cockpit"."konto_eigene_rolle"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."konto_eigene_rolle_kein_betreuer"();

INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('eigene_rolle_geaendert'), ('eigene_rolle_vergeben'), ('eigene_rolle_entzogen')
ON CONFLICT (art) DO NOTHING;
