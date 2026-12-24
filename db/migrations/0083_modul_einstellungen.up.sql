-- COPI-261: Datenmodell für Einstellungen, Agenten-Token und Updates deklarativer Module.
--
--   1. **`cockpit.modul_einstellung`:** nur angehängt, die jüngste Zeile je (modul_kennung, einstellung) gilt. Der Wert steht
--      in `wert` oder verschlüsselt in `geheimnis` (`geheimnisse/tresor.ts`); beide NULL heißt zurückgesetzt.
--   2. **`cockpit.modul_vorlage`:** die Vorlagen eines installierten Pakets, je Inhaltssumme und Pfad, unveränderlich.
--   3. **`cockpit.modul_quelle_stand`:** eine Zeile je Modul zur Suche nach neuen Versionen. Technischer Stand, wird
--      aktualisiert, aber nie gelöscht.
--   4. **`cockpit.api_token`:** Bindung an Modul und Agent (beide oder keins, danach fest) und die letzte Nutzung.
--   5. Die Glocke liest neben den Modul-Ereignissen auch `kern.modul-update` (Teilindex aus 0075).
--
-- An den drei neuen Tabellen hat außer dem Eigentümer keine Rolle ein Recht, auch keins aus `ALTER DEFAULT PRIVILEGES`:
-- weder die Rolle eines Moduls noch die Leserolle liest Einstellungen oder Vorlagen.

CREATE TABLE "cockpit"."modul_einstellung" (
    id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    modul_kennung  text        NOT NULL,
    einstellung    text        NOT NULL,
    wert           jsonb,
    geheimnis      bytea,
    -- Konto-ID als Kennung, ohne Fremdschlüssel (wie `modul_pruefung.angefragt_von`).
    gesetzt_von    text        NOT NULL,
    gesetzt_am     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT modul_einstellung_modul_form CHECK (modul_kennung ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT modul_einstellung_einstellung_form CHECK (einstellung ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT modul_einstellung_wert_oder_geheimnis CHECK (num_nonnulls(wert, geheimnis) <= 1),
    CONSTRAINT modul_einstellung_gesetzt_von_nicht_leer CHECK (btrim(gesetzt_von) <> '')
);

CREATE INDEX "modul_einstellung_juengste" ON "cockpit"."modul_einstellung" (modul_kennung, einstellung, id DESC);

CREATE TABLE "cockpit"."modul_vorlage" (
    inhalt_summe text NOT NULL,
    pfad         text NOT NULL,
    inhalt       text NOT NULL,
    PRIMARY KEY (inhalt_summe, pfad),
    CONSTRAINT modul_vorlage_inhalt_summe_form CHECK (inhalt_summe ~ '^[0-9a-f]{64}$'),
    CONSTRAINT modul_vorlage_pfad_form CHECK (char_length(pfad) BETWEEN 1 AND 500)
);

CREATE TABLE "cockpit"."modul_quelle_stand" (
    modul_kennung     text        PRIMARY KEY,
    -- `github.com/<besitzer>/<repo>` in Kleinschreibung; der Stand gilt nur für diese Quelle.
    quelle            text,
    neueste_version   text,
    geprueft_am       timestamptz,
    versucht_am       timestamptz,
    fehler            text,
    angefordert_am    timestamptz,
    gemeldete_version text,
    CONSTRAINT modul_quelle_stand_modul_form CHECK (modul_kennung ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT modul_quelle_stand_quelle_form CHECK (char_length(quelle) BETWEEN 1 AND 200),
    CONSTRAINT modul_quelle_stand_neueste_version_form CHECK (char_length(neueste_version) BETWEEN 1 AND 100),
    CONSTRAINT modul_quelle_stand_gemeldete_version_form CHECK (char_length(gemeldete_version) BETWEEN 1 AND 100),
    CONSTRAINT modul_quelle_stand_fehler_form CHECK (char_length(fehler) BETWEEN 1 AND 1000)
);

CREATE FUNCTION "cockpit"."modul_ablage_nur_anhaengen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'modul_ablage_nur_anhaengen: In % wird nie geaendert, ein neuer Stand ist eine neue Zeile', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER "modul_einstellung_nur_neu" BEFORE UPDATE ON "cockpit"."modul_einstellung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."modul_ablage_nur_anhaengen"();
CREATE TRIGGER "modul_einstellung_nie_loeschen" BEFORE DELETE ON "cockpit"."modul_einstellung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "modul_vorlage_nur_neu" BEFORE UPDATE ON "cockpit"."modul_vorlage"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."modul_ablage_nur_anhaengen"();
CREATE TRIGGER "modul_vorlage_nie_loeschen" BEFORE DELETE ON "cockpit"."modul_vorlage"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "modul_quelle_stand_nie_loeschen" BEFORE DELETE ON "cockpit"."modul_quelle_stand"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

DO $$
DECLARE
    fremd record;
BEGIN
    FOR fremd IN
        SELECT DISTINCT c.relname AS tabelle,
               CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END AS empfaenger
          FROM pg_class c, aclexplode(c.relacl) a
         WHERE c.oid IN ('"cockpit"."modul_einstellung"'::regclass, '"cockpit"."modul_vorlage"'::regclass,
                         '"cockpit"."modul_quelle_stand"'::regclass)
           AND a.grantee <> c.relowner
    LOOP
        EXECUTE format('REVOKE ALL ON TABLE "cockpit".%I FROM %s', fremd.tabelle, fremd.empfaenger);
    END LOOP;
END;
$$;

ALTER TABLE "cockpit"."api_token"
    ADD COLUMN "modul_kennung" text,
    ADD COLUMN "agent_kennung" text,
    ADD COLUMN "zuletzt_benutzt_am" timestamptz,
    ADD CONSTRAINT "api_token_bindung_paarweise" CHECK (("modul_kennung" IS NULL) = ("agent_kennung" IS NULL)),
    ADD CONSTRAINT "api_token_modul_form" CHECK ("modul_kennung" ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    ADD CONSTRAINT "api_token_agent_form" CHECK ("agent_kennung" ~ '^[a-z0-9][a-z0-9_.-]{0,62}$');

CREATE OR REPLACE FUNCTION "cockpit"."api_token_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."name" IS DISTINCT FROM OLD."name"
       OR NEW."token_hash" IS DISTINCT FROM OLD."token_hash"
       OR NEW."scopes" IS DISTINCT FROM OLD."scopes"
       OR NEW."erzeugt_am" IS DISTINCT FROM OLD."erzeugt_am"
       OR NEW."modul_kennung" IS DISTINCT FROM OLD."modul_kennung"
       OR NEW."agent_kennung" IS DISTINCT FROM OLD."agent_kennung"
    THEN
        RAISE EXCEPTION 'api_token_unveraenderlich: Name, Hash, Rechte, Bindung und Erzeugungszeitpunkt stehen fest; fuer andere Rechte gibt es einen neuen Zugang';
    END IF;

    IF OLD."widerrufen_am" IS NOT NULL AND NEW."widerrufen_am" IS DISTINCT FROM OLD."widerrufen_am" THEN
        RAISE EXCEPTION 'api_token_widerruf_bleibt: Ein widerrufener Zugang wird nie wieder gueltig';
    END IF;

    RETURN NEW;
END;
$$;

-- Die Bedingung steht wörtlich wie in `modulGlockenEreignisseLesen`, damit Postgres den Index nimmt.
DROP INDEX "cockpit"."ereignis_glocke_modul";
CREATE INDEX "ereignis_glocke_modul" ON "cockpit"."ereignis" (ausgeloest_am DESC, id DESC)
    WHERE (schluessel NOT LIKE 'kern.%' OR schluessel = 'kern.modul-update') AND schwere IN ('achtung', 'stoerung');

INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('modul_einstellung_geaendert'), ('modul_pruefung_angefordert')
ON CONFLICT (art) DO NOTHING;
