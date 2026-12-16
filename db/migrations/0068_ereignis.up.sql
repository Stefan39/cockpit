-- Cockpit 2.0, Etappe 2b (COPI-259, E8/E9): Ereignisse und ihre Zustellungen. Zwei Tabellen, nie gelöscht (0025, Vorlage 0050 und
-- 0067):
--
--   * `ereignis` ist nur anhängbar: ein ausgelöstes Ereignis wird nie geändert. `schluessel` ist `<modul>.<kennung>`; `daten`
--     hält nur Kennungen und Zahlen (die Anwendung prüft es wie das Protokoll), nie Freitext, nie ein Geheimnis. `betrifft` ist
--     das Konto, das es angeht (die Glocke zeigt nur diese).
--   * `ereignis_zustellung`: je Weg und Ziel eine Zeile. Bei `weg = 'mail'` ist `ziel` die Konto-ID, nie die Adresse: sie wird erst
--     bei der Zustellung aufgelöst. Geändert werden nur `zustand`, `versuche`, `naechster_versuch_am` und `letzter_fehler`;
--     `zugestellt` und `fehlgeschlagen` sind endgültig, `versuche` sinkt nie. `letzter_fehler` ist ein kurzer Code, nie ein Text
--     des Transports. `naechster_versuch_am` ist zugleich die Beanspruchung: wer eine Zeile zustellt, setzt ihn mit
--     `FOR UPDATE SKIP LOCKED` auf das Ende seiner Frist (die Anwendung, `ereignisse/speicher.ts`).

CREATE TABLE "cockpit"."ereignis" (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    schluessel    text        NOT NULL,
    schwere       text        NOT NULL,
    betrifft      text        NULL REFERENCES "cockpit"."user" ("id"),
    daten         jsonb       NOT NULL DEFAULT '{}'::jsonb,
    ausgeloest_am timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ereignis_schluessel_form CHECK (schluessel ~ '^[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT ereignis_schwere_bekannt CHECK (schwere IN ('info', 'achtung', 'stoerung', 'sicherheit')),
    CONSTRAINT ereignis_daten_objekt CHECK (jsonb_typeof(daten) = 'object')
);

CREATE INDEX "ereignis_schluessel" ON "cockpit"."ereignis" (schluessel, id DESC);
CREATE INDEX "ereignis_betrifft" ON "cockpit"."ereignis" (betrifft, id DESC) WHERE betrifft IS NOT NULL;

CREATE FUNCTION "cockpit"."ereignis_nur_anhaengen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'ereignis_nur_anhaengen: Ein ausgeloestes Ereignis wird nie geaendert';
END;
$$;

CREATE TRIGGER "ereignis_nur_anhaengen" BEFORE UPDATE ON "cockpit"."ereignis"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."ereignis_nur_anhaengen"();
CREATE TRIGGER "ereignis_nie_loeschen" BEFORE DELETE ON "cockpit"."ereignis"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

CREATE TABLE "cockpit"."ereignis_zustellung" (
    id                   bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ereignis_id          bigint      NOT NULL REFERENCES "cockpit"."ereignis" ("id"),
    weg                  text        NOT NULL,
    ziel                 text        NOT NULL,
    versuche             integer     NOT NULL DEFAULT 0,
    zustand              text        NOT NULL DEFAULT 'offen',
    naechster_versuch_am timestamptz NULL,
    letzter_fehler       text        NULL,
    CONSTRAINT ereignis_zustellung_weg_form CHECK (weg ~ '^[a-z]{2,20}$'),
    CONSTRAINT ereignis_zustellung_ziel_form CHECK (char_length(ziel) BETWEEN 1 AND 200),
    CONSTRAINT ereignis_zustellung_versuche CHECK (versuche >= 0),
    CONSTRAINT ereignis_zustellung_zustand CHECK (zustand IN ('offen', 'zugestellt', 'fehlgeschlagen')),
    CONSTRAINT ereignis_zustellung_fehler_code CHECK (letzter_fehler IS NULL OR letzter_fehler ~ '^[a-z0-9-]{1,40}$'),
    CONSTRAINT ereignis_zustellung_einmal UNIQUE (ereignis_id, weg, ziel)
);

CREATE INDEX "ereignis_zustellung_faellig" ON "cockpit"."ereignis_zustellung" (naechster_versuch_am) WHERE zustand = 'offen';

CREATE FUNCTION "cockpit"."ereignis_zustellung_nur_stand"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.ereignis_id IS DISTINCT FROM OLD.ereignis_id
        OR NEW.weg IS DISTINCT FROM OLD.weg
        OR NEW.ziel IS DISTINCT FROM OLD.ziel THEN
        RAISE EXCEPTION 'ereignis_zustellung_nur_stand: An einer Zustellung aendern sich nur Zustand, Versuche, naechster Versuch und letzter Fehler';
    END IF;
    IF OLD.zustand = 'zugestellt' AND NEW.zustand IS DISTINCT FROM OLD.zustand THEN
        RAISE EXCEPTION 'ereignis_zustellung_nur_stand: Eine zugestellte Zustellung bleibt zugestellt';
    END IF;
    IF OLD.zustand = 'fehlgeschlagen' AND NEW.zustand IS DISTINCT FROM OLD.zustand THEN
        RAISE EXCEPTION 'ereignis_zustellung_nur_stand: Eine fehlgeschlagene Zustellung bleibt fehlgeschlagen';
    END IF;
    IF NEW.versuche < OLD.versuche THEN
        RAISE EXCEPTION 'ereignis_zustellung_nur_stand: Die Zahl der Versuche sinkt nie';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ereignis_zustellung_nur_stand" BEFORE UPDATE ON "cockpit"."ereignis_zustellung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."ereignis_zustellung_nur_stand"();
CREATE TRIGGER "ereignis_zustellung_nie_loeschen" BEFORE DELETE ON "cockpit"."ereignis_zustellung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
