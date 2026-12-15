-- Cockpit 2.0, Etappe 2a (COPI-259): Dashboards aus Widgets. Vier Tabellen, alle nie gelöscht (0025), nur markiert:
--
--   1. `cockpit.dashboard`: ein Dashboard gehört genau einem Konto (`besitzer_id`, „eigenes") oder ist das Dashboard einer
--      Rolle (`rolle`). Je Rolle höchstens ein aktives. Änderbar sind nur der Titel und einmal die Löschmarke.
--   2. `cockpit.dashboard_teilen`: ein eigenes Dashboard mit einer Rolle geteilt. Je Dashboard und Rolle höchstens eine
--      aktive Zeile; Zurücknehmen markiert sie.
--   3. `cockpit.dashboard_widget`: ein Widget (`<modul>.<kennung>`) auf einem Dashboard. Änderbar sind Position, Größe,
--      Einstellungen und einmal die Löschmarke.
--   4. `cockpit.start_dashboard`: welches Dashboard ein Konto als Start gewählt hat — nur anhängen, die jüngste Zeile gilt,
--      `dashboard_id` NULL heißt „das der Rolle". Eine Wahl, die nicht mehr sichtbar ist, wirkt nicht (`startDashboardLesen`).
--
-- Fremdschlüssel ohne CASCADE/SET NULL (Muster 0024/0035).

CREATE TABLE "cockpit"."dashboard" (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    titel         text        NOT NULL,
    besitzer_id   text        NULL REFERENCES "cockpit"."user" ("id"),
    rolle         text        NULL,
    erstellt_von  text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    erstellt_am   timestamptz NOT NULL DEFAULT now(),
    geloescht_am  timestamptz,
    geloescht_von text        REFERENCES "cockpit"."user" ("id"),
    CONSTRAINT dashboard_titel_laenge CHECK (char_length(btrim(titel)) BETWEEN 1 AND 60 AND char_length(titel) <= 60),
    CONSTRAINT dashboard_besitzer_oder_rolle CHECK ((besitzer_id IS NULL) <> (rolle IS NULL)),
    CONSTRAINT dashboard_rolle_bekannt CHECK (rolle IS NULL OR rolle IN ('betreuer', 'betriebs_admin', 'betrieb_mitarbeiter')),
    CONSTRAINT dashboard_geloescht_vollstaendig CHECK ((geloescht_am IS NULL) = (geloescht_von IS NULL))
);

CREATE UNIQUE INDEX "dashboard_ein_aktives_je_rolle" ON "cockpit"."dashboard" (rolle) WHERE rolle IS NOT NULL AND geloescht_am IS NULL;
CREATE INDEX "dashboard_besitzer" ON "cockpit"."dashboard" (besitzer_id) WHERE besitzer_id IS NOT NULL AND geloescht_am IS NULL;

CREATE TABLE "cockpit"."dashboard_teilen" (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    dashboard_id  bigint      NOT NULL REFERENCES "cockpit"."dashboard" ("id"),
    rolle         text        NOT NULL,
    geteilt_von   text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    geteilt_am    timestamptz NOT NULL DEFAULT now(),
    geloescht_am  timestamptz,
    geloescht_von text        REFERENCES "cockpit"."user" ("id"),
    CONSTRAINT dashboard_teilen_rolle_bekannt CHECK (rolle IN ('betreuer', 'betriebs_admin', 'betrieb_mitarbeiter')),
    CONSTRAINT dashboard_teilen_geloescht_vollstaendig CHECK ((geloescht_am IS NULL) = (geloescht_von IS NULL))
);

CREATE UNIQUE INDEX "dashboard_teilen_einmal_je_rolle" ON "cockpit"."dashboard_teilen" (dashboard_id, rolle) WHERE geloescht_am IS NULL;
CREATE INDEX "dashboard_teilen_rolle" ON "cockpit"."dashboard_teilen" (rolle) WHERE geloescht_am IS NULL;

CREATE TABLE "cockpit"."dashboard_widget" (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    dashboard_id  bigint      NOT NULL REFERENCES "cockpit"."dashboard" ("id"),
    schluessel    text        NOT NULL,
    position      integer     NOT NULL,
    groesse       text        NOT NULL,
    einstellungen jsonb       NOT NULL DEFAULT '{}',
    geloescht_am  timestamptz,
    geloescht_von text        REFERENCES "cockpit"."user" ("id"),
    CONSTRAINT dashboard_widget_schluessel_form CHECK (schluessel ~ '^[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT dashboard_widget_position CHECK (position >= 0),
    CONSTRAINT dashboard_widget_groesse CHECK (groesse IN ('1x1', '2x1', '3x1', '1x2', '2x2', '3x2')),
    CONSTRAINT dashboard_widget_einstellungen_objekt CHECK (jsonb_typeof(einstellungen) = 'object'),
    CONSTRAINT dashboard_widget_geloescht_vollstaendig CHECK ((geloescht_am IS NULL) = (geloescht_von IS NULL))
);

CREATE INDEX "dashboard_widget_dashboard" ON "cockpit"."dashboard_widget" (dashboard_id, position) WHERE geloescht_am IS NULL;

CREATE TABLE "cockpit"."start_dashboard" (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    benutzer_id   text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    dashboard_id  bigint      NULL REFERENCES "cockpit"."dashboard" ("id"),
    gesetzt_am    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "start_dashboard_juengste" ON "cockpit"."start_dashboard" (benutzer_id, id DESC);

-- Was sich nach der Anlage ändern darf: je Tabelle die genannten Spalten, dazu einmal die Löschmarke, nie zurück.
CREATE FUNCTION "cockpit"."dashboard_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."geloescht_am" IS NOT NULL THEN
        RAISE EXCEPTION 'dashboard_geloescht_endgueltig: Ein als geloescht markierter Eintrag in % bleibt es', TG_TABLE_NAME;
    END IF;
    IF TG_TABLE_NAME = 'dashboard'
       AND (NEW."id", NEW."besitzer_id", NEW."rolle", NEW."erstellt_von", NEW."erstellt_am")
           IS DISTINCT FROM (OLD."id", OLD."besitzer_id", OLD."rolle", OLD."erstellt_von", OLD."erstellt_am")
    THEN
        RAISE EXCEPTION 'dashboard_unveraenderlich: An einem Dashboard aendern sich nur Titel und Loeschmarke';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION "cockpit"."dashboard_teilen_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."geloescht_am" IS NOT NULL
       OR (NEW."id", NEW."dashboard_id", NEW."rolle", NEW."geteilt_von", NEW."geteilt_am")
          IS DISTINCT FROM (OLD."id", OLD."dashboard_id", OLD."rolle", OLD."geteilt_von", OLD."geteilt_am")
    THEN
        RAISE EXCEPTION 'dashboard_teilen_unveraenderlich: Eine Freigabe wird nur einmal als geloescht markiert';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION "cockpit"."dashboard_widget_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."geloescht_am" IS NOT NULL
       OR (NEW."id", NEW."dashboard_id", NEW."schluessel") IS DISTINCT FROM (OLD."id", OLD."dashboard_id", OLD."schluessel")
    THEN
        RAISE EXCEPTION 'dashboard_widget_unveraenderlich: An einem Widget aendern sich nur Position, Groesse, Einstellungen und einmal die Loeschmarke';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION "cockpit"."start_dashboard_bleibt"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'start_dashboard_bleibt: Eine Startwahl wird nie geaendert, eine neue Wahl ist eine neue Zeile';
END;
$$;

CREATE TRIGGER "dashboard_kette" BEFORE UPDATE ON "cockpit"."dashboard"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."dashboard_pruefen"();
CREATE TRIGGER "dashboard_teilen_kette" BEFORE UPDATE ON "cockpit"."dashboard_teilen"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."dashboard_teilen_pruefen"();
CREATE TRIGGER "dashboard_widget_kette" BEFORE UPDATE ON "cockpit"."dashboard_widget"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."dashboard_widget_pruefen"();
CREATE TRIGGER "start_dashboard_nur_neu" BEFORE UPDATE ON "cockpit"."start_dashboard"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."start_dashboard_bleibt"();

CREATE TRIGGER "dashboard_nie_loeschen" BEFORE DELETE ON "cockpit"."dashboard"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "dashboard_teilen_nie_loeschen" BEFORE DELETE ON "cockpit"."dashboard_teilen"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "dashboard_widget_nie_loeschen" BEFORE DELETE ON "cockpit"."dashboard_widget"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "start_dashboard_nie_loeschen" BEFORE DELETE ON "cockpit"."start_dashboard"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
