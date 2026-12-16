-- Cockpit 2.0, Etappe 2b (COPI-259, E5): Admin-Vertretung auf Zeit. Der Betriebs-Admin gibt einer Betreuer-Person für höchstens
-- 30 Tage seine Rechte (ohne `betreuer_zugriff_freigeben`: die Betreuung gibt sich keine Fachdaten frei). Eine Tabelle, nie
-- gelöscht (0025, Vorlage 0050):
--
--   * `bis` endet die Vertretung von selbst; sie wird beim Lesen des Zugangs geprüft, es gibt keinen Takt.
--   * Das Ende darf höchstens 30 Tage nach der Erteilung liegen (CHECK).
--   * Geändert werden nur die Endfelder `beendet_am/von`, einmal (vorzeitiges Ende durch den Betriebs-Admin).
--
-- Dazu die Protokollarten `admin_vertretung_erteilt` und `admin_vertretung_beendet` (Einzelheit `bis` gibt es seit 0066).

CREATE TABLE "cockpit"."admin_vertretung" (
    id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    an          text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    erteilt_von text        NOT NULL REFERENCES "cockpit"."user" ("id"),
    bis         timestamptz NOT NULL,
    erteilt_am  timestamptz NOT NULL DEFAULT now(),
    beendet_am  timestamptz NULL,
    beendet_von text        NULL REFERENCES "cockpit"."user" ("id"),
    CONSTRAINT admin_vertretung_ende_paarweise CHECK ((beendet_am IS NULL) = (beendet_von IS NULL)),
    CONSTRAINT admin_vertretung_bis_nach_erteilung CHECK (bis > erteilt_am),
    CONSTRAINT admin_vertretung_hoechstens_30_tage CHECK (bis <= erteilt_am + interval '30 days')
);

CREATE INDEX "admin_vertretung_an" ON "cockpit"."admin_vertretung" (an, bis DESC);

CREATE FUNCTION "cockpit"."admin_vertretung_nur_beenden"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.an IS DISTINCT FROM OLD.an
        OR NEW.erteilt_von IS DISTINCT FROM OLD.erteilt_von
        OR NEW.bis IS DISTINCT FROM OLD.bis
        OR NEW.erteilt_am IS DISTINCT FROM OLD.erteilt_am
        OR (OLD.beendet_am IS NOT NULL
            AND (NEW.beendet_am IS DISTINCT FROM OLD.beendet_am OR NEW.beendet_von IS DISTINCT FROM OLD.beendet_von)) THEN
        RAISE EXCEPTION 'admin_vertretung_nur_beenden: An einer Vertretung aendert sich nur das Ende, und das einmal';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "admin_vertretung_nur_beenden" BEFORE UPDATE ON "cockpit"."admin_vertretung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."admin_vertretung_nur_beenden"();
CREATE TRIGGER "admin_vertretung_nie_loeschen" BEFORE DELETE ON "cockpit"."admin_vertretung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('admin_vertretung_erteilt'), ('admin_vertretung_beendet')
ON CONFLICT (art) DO NOTHING;
