-- Cockpit 2.0, Etappe 2b (COPI-259, E7/E8): Kanäle der Instanz, Regeln und persönliche Wege. Drei Tabellen, nie gelöscht (0025,
-- Vorlage 0050 und 0065):
--
--   1. `cockpit.ereignis_kanal`: ein Kanal der Instanz — `mail` (feste Adresse in `ziel`), `slack` (Incoming-Webhook als
--      Geheimnis) oder `telegram` (Bot-Token als Geheimnis, Chat-ID in `ziel`). Das Geheimnis steht nur verschlüsselt in
--      `geheimnis` (AES-256-GCM, `geheimnisse/tresor.ts`) und wird nie wieder angezeigt. Entfernt wird nur markiert
--      (`geloescht_am/von`); ein entfernter Kanal stellt nichts mehr zu. (Der Name `kanal` gehört dem Chat, 0024.)
--   2. `cockpit.ereignis_regel`: Ereignisart × Kanal, nur angehängt. Die jüngste Zeile je (schluessel, kanal_id) gilt.
--   3. `cockpit.konto_weg`: der persönliche Weg eines Kontos — „Mail an mich" und „Push" je Ereignisart, nur angehängt. Die
--      jüngste Zeile je (benutzer_id, schluessel, weg) gilt; ohne Zeile ist der Weg aus.
--
-- Dazu die Protokollarten `kanal_angelegt`, `kanal_entfernt` und `regel_geaendert`.

CREATE TABLE "cockpit"."ereignis_kanal" (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    art           text        NOT NULL,
    name          text        NOT NULL,
    ziel          text        NULL,
    geheimnis     bytea       NULL,
    angelegt_von  text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    angelegt_am   timestamptz NOT NULL DEFAULT now(),
    geloescht_am  timestamptz NULL,
    geloescht_von text        NULL REFERENCES "cockpit"."user" ("id"),
    CONSTRAINT ereignis_kanal_art_bekannt CHECK (art IN ('mail', 'slack', 'telegram')),
    CONSTRAINT ereignis_kanal_name_laenge CHECK (char_length(name) BETWEEN 1 AND 60),
    CONSTRAINT ereignis_kanal_ziel_laenge CHECK (ziel IS NULL OR char_length(ziel) BETWEEN 1 AND 200),
    -- Mail: Adresse, kein Geheimnis. Slack: Geheimnis, kein Ziel. Telegram: beides.
    CONSTRAINT ereignis_kanal_felder_passen CHECK (
        (art = 'mail' AND ziel IS NOT NULL AND geheimnis IS NULL)
        OR (art = 'slack' AND ziel IS NULL AND geheimnis IS NOT NULL)
        OR (art = 'telegram' AND ziel IS NOT NULL AND geheimnis IS NOT NULL)
    ),
    CONSTRAINT ereignis_kanal_loeschung_paarweise CHECK ((geloescht_am IS NULL) = (geloescht_von IS NULL))
);

CREATE TABLE "cockpit"."ereignis_regel" (
    id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    schluessel  text        NOT NULL,
    kanal_id    bigint      NOT NULL REFERENCES "cockpit"."ereignis_kanal" ("id"),
    aktiv       boolean     NOT NULL,
    gesetzt_von text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    gesetzt_am  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ereignis_regel_schluessel_form CHECK (schluessel ~ '^[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9][a-z0-9-]{0,62}$')
);

CREATE INDEX "ereignis_regel_juengste" ON "cockpit"."ereignis_regel" (schluessel, kanal_id, id DESC);

CREATE TABLE "cockpit"."konto_weg" (
    id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    benutzer_id text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    schluessel  text        NOT NULL,
    weg         text        NOT NULL,
    aktiv       boolean     NOT NULL,
    gesetzt_am  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT konto_weg_schluessel_form CHECK (schluessel ~ '^[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT konto_weg_weg_bekannt CHECK (weg IN ('mail', 'push'))
);

CREATE INDEX "konto_weg_juengste" ON "cockpit"."konto_weg" (benutzer_id, schluessel, weg, id DESC);
CREATE INDEX "konto_weg_schluessel" ON "cockpit"."konto_weg" (schluessel, id DESC);

-- Am Kanal ändert sich nur die Löschmarke, und nur einmal.
CREATE FUNCTION "cockpit"."ereignis_kanal_nur_loeschen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.geloescht_am IS NOT NULL
        OR NEW.id IS DISTINCT FROM OLD.id
        OR NEW.art IS DISTINCT FROM OLD.art
        OR NEW.name IS DISTINCT FROM OLD.name
        OR NEW.ziel IS DISTINCT FROM OLD.ziel
        OR NEW.geheimnis IS DISTINCT FROM OLD.geheimnis
        OR NEW.angelegt_von IS DISTINCT FROM OLD.angelegt_von
        OR NEW.angelegt_am IS DISTINCT FROM OLD.angelegt_am THEN
        RAISE EXCEPTION 'ereignis_kanal_nur_loeschen: An einem Kanal aendert sich nur die Loeschmarke, und nur einmal';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION "cockpit"."ereignis_einstellung_nur_anhaengen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'ereignis_einstellung_nur_anhaengen: Eine Regel oder ein Weg wird nie geaendert, eine neue Einstellung ist eine neue Zeile';
END;
$$;

CREATE TRIGGER "ereignis_kanal_nur_loeschen" BEFORE UPDATE ON "cockpit"."ereignis_kanal"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."ereignis_kanal_nur_loeschen"();
CREATE TRIGGER "ereignis_kanal_nie_loeschen" BEFORE DELETE ON "cockpit"."ereignis_kanal"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "ereignis_regel_nur_neu" BEFORE UPDATE ON "cockpit"."ereignis_regel"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."ereignis_einstellung_nur_anhaengen"();
CREATE TRIGGER "ereignis_regel_nie_loeschen" BEFORE DELETE ON "cockpit"."ereignis_regel"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "konto_weg_nur_neu" BEFORE UPDATE ON "cockpit"."konto_weg"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."ereignis_einstellung_nur_anhaengen"();
CREATE TRIGGER "konto_weg_nie_loeschen" BEFORE DELETE ON "cockpit"."konto_weg"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('kanal_angelegt'), ('kanal_entfernt'), ('regel_geaendert')
ON CONFLICT (art) DO NOTHING;
