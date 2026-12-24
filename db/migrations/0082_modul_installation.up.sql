-- COPI-261: Datenmodell für den Installer deklarativer Module.
--
--   1. **`cockpit.modul_pruefung`:** wer ein Paket (Quelle, Version) prüfen lässt, legt eine Zeile `offen` an; der Installer
--      schließt sie einmal als `geprueft` (Commit, Inhaltssumme, Manifest, geplante Schritte, fremde Quelle) oder
--      `abgelehnt` (Grund). Danach ändert sich nichts mehr.
--   2. **`cockpit.installer`:** genau eine Zeile, das Lebenszeichen des Dienstes.
--      **`cockpit.installer_sperre`:** bleibt leer; an ihr sperrt sich der arbeitende Installer (`LOCK TABLE`).
--   3. **Art `modul-installieren`** in `cockpit.eingriff`: Ziel ist eine geprüfte Prüfung (`pruefung_id`) und die Kennung
--      ihres Manifests. Erledigt nur, wenn die aktive Modul-Zeile die Inhaltssumme der Prüfung trägt. Höchstens ein
--      offener Antrag je Modul, über `modul` und `modul-installieren` hinweg (der Index behält seinen Namen).
--   4. **`cockpit.modul`:** `paket_version`, `inhalt_summe`, `view_schema` (NULL = Bestandsmodul in `cockpit`), unveränderlich wie der Rest.

CREATE TABLE "cockpit"."modul_pruefung" (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    quelle           text        NOT NULL,
    version          text        NOT NULL,
    "commit"         text,
    inhalt_summe     text,
    manifest         jsonb,
    schritte         jsonb,
    fremd            boolean,
    status           text        NOT NULL DEFAULT 'offen',
    grund            text,
    -- Konto-ID als Kennung, ohne Fremdschlüssel (wie `eingriff.beantragt_von`).
    angefragt_von    text        NOT NULL,
    angefragt_am     timestamptz NOT NULL DEFAULT now(),
    abgeschlossen_am timestamptz,
    CONSTRAINT modul_pruefung_quelle_form CHECK (char_length(btrim(quelle)) BETWEEN 1 AND 500),
    CONSTRAINT modul_pruefung_version_form CHECK (char_length(btrim(version)) BETWEEN 1 AND 100),
    CONSTRAINT modul_pruefung_angefragt_von_nicht_leer CHECK (btrim(angefragt_von) <> ''),
    CONSTRAINT modul_pruefung_status_bekannt CHECK (status IN ('offen', 'geprueft', 'abgelehnt')),
    CONSTRAINT modul_pruefung_commit_form CHECK ("commit" ~ '^[0-9a-f]{40}$'),
    CONSTRAINT modul_pruefung_inhalt_summe_form CHECK (inhalt_summe ~ '^[0-9a-f]{64}$'),
    CONSTRAINT modul_pruefung_manifest_objekt CHECK (jsonb_typeof(manifest) = 'object'),
    CONSTRAINT modul_pruefung_schritte_objekt CHECK (jsonb_typeof(schritte) = 'object'),
    CONSTRAINT modul_pruefung_grund_form CHECK (char_length(btrim(grund)) BETWEEN 1 AND 1000),
    CONSTRAINT modul_pruefung_ergebnis_passt CHECK (
        CASE status
            WHEN 'offen' THEN num_nonnulls("commit", inhalt_summe, manifest, schritte, fremd, grund, abgeschlossen_am) = 0
            WHEN 'geprueft' THEN num_nulls("commit", inhalt_summe, manifest, schritte, fremd, abgeschlossen_am) = 0 AND grund IS NULL
            ELSE grund IS NOT NULL AND abgeschlossen_am IS NOT NULL
        END
    )
);

CREATE FUNCTION "cockpit"."modul_pruefung_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'offen' THEN
            RAISE EXCEPTION 'modul_pruefung_start_status: Eine Pruefung beginnt immer als offen, nicht als %', NEW."status";
        END IF;
        RETURN NEW;
    END IF;

    IF OLD."status" <> 'offen' THEN
        RAISE EXCEPTION 'modul_pruefung_abgeschlossen: Eine abgeschlossene Pruefung aendert sich nicht';
    END IF;
    IF ROW(NEW."quelle", NEW."version", NEW."angefragt_von", NEW."angefragt_am", NEW."abgeschlossen_am")
       IS DISTINCT FROM ROW(OLD."quelle", OLD."version", OLD."angefragt_von", OLD."angefragt_am", OLD."abgeschlossen_am")
    THEN
        RAISE EXCEPTION 'modul_pruefung_unveraenderlich: Quelle, Version, Antragsteller und Zeitpunkte aendern sich nicht';
    END IF;
    IF NEW."status" <> 'offen' THEN
        NEW."abgeschlossen_am" := now();
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "modul_pruefung_kette" BEFORE INSERT OR UPDATE ON "cockpit"."modul_pruefung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."modul_pruefung_pruefen"();

CREATE TRIGGER "modul_pruefung_nie_loeschen" BEFORE DELETE ON "cockpit"."modul_pruefung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

CREATE TABLE "cockpit"."installer" (
    id           boolean     PRIMARY KEY DEFAULT true,
    version      text        NOT NULL,
    gemeldet_am  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT installer_genau_eine_zeile CHECK (id),
    CONSTRAINT installer_version_nicht_leer CHECK (btrim(version) <> '')
);

CREATE TRIGGER "installer_nie_loeschen" BEFORE DELETE ON "cockpit"."installer"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

-- Die Sperre des Installers: `LOCK TABLE … IN EXCLUSIVE MODE` in einer offenen Transaktion, mit dem Zugang des Cockpits. Einen
-- Advisory-Lock dürfte jede Datenbankrolle nehmen, auch die eines Moduls; eine Tabelle sperrt nur, wer Rechte an ihr hat. Deshalb
-- hat außer dem Eigentümer keine Rolle ein Recht, auch keins aus `ALTER DEFAULT PRIVILEGES`. `pg_dump` (ACCESS SHARE) sperrt sie nicht aus.
CREATE TABLE "cockpit"."installer_sperre" (
    id boolean PRIMARY KEY DEFAULT true,
    CONSTRAINT installer_sperre_genau_eine_zeile CHECK (id)
);

DO $$
DECLARE
    empfaenger text;
BEGIN
    FOR empfaenger IN
        SELECT DISTINCT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END
          FROM pg_class c, aclexplode(c.relacl) a
         WHERE c.oid = '"cockpit"."installer_sperre"'::regclass
           AND a.grantee <> c.relowner
    LOOP
        EXECUTE format('REVOKE ALL ON TABLE "cockpit"."installer_sperre" FROM %s', empfaenger);
    END LOOP;
END;
$$;

CREATE TRIGGER "installer_sperre_nie_loeschen" BEFORE DELETE ON "cockpit"."installer_sperre"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

ALTER TABLE "cockpit"."eingriff"
    ADD COLUMN "pruefung_id" bigint REFERENCES "cockpit"."modul_pruefung" (id);

ALTER TABLE "cockpit"."eingriff" DROP CONSTRAINT "eingriff_art_bekannt";
ALTER TABLE "cockpit"."eingriff"
    ADD CONSTRAINT "eingriff_art_bekannt" CHECK (art IN ('cockpit-image', 'modul', 'modul-installieren'));

ALTER TABLE "cockpit"."eingriff" DROP CONSTRAINT "eingriff_art_passt";
ALTER TABLE "cockpit"."eingriff"
    ADD CONSTRAINT "eingriff_art_passt" CHECK (
        (art = 'cockpit-image'
            AND ziel_digest IS NOT NULL AND digest_vorher IS NOT NULL
            AND modul_kennung IS NULL AND ziel_commit IS NULL AND herkunft_vorher IS NULL AND pruefung_id IS NULL)
        OR (art = 'modul'
            AND ziel_digest IS NULL AND digest_vorher IS NULL AND pruefung_id IS NULL
            AND modul_kennung ~ '^[a-z0-9][a-z0-9-]{0,62}$'
            AND ziel_commit ~ '^[0-9a-f]{7,40}$'
            AND char_length(herkunft_vorher) BETWEEN 1 AND 500)
        OR (art = 'modul-installieren'
            AND ziel_digest IS NULL AND digest_vorher IS NULL AND ziel_commit IS NULL AND herkunft_vorher IS NULL
            AND pruefung_id IS NOT NULL
            AND modul_kennung IS NOT NULL AND modul_kennung ~ '^[a-z0-9][a-z0-9-]{0,62}$')
    );

ALTER TABLE "cockpit"."eingriff" DROP CONSTRAINT "eingriff_ziel_version_passt";
ALTER TABLE "cockpit"."eingriff"
    ADD CONSTRAINT "eingriff_ziel_version_passt" CHECK (
        (art IN ('modul', 'modul-installieren') AND ziel_version IS NULL)
        OR (art = 'cockpit-image' AND (ziel_version IS NOT NULL) = (freigegeben_am IS NOT NULL))
    );

DROP INDEX "cockpit"."eingriff_ein_offener_antrag";
CREATE UNIQUE INDEX "eingriff_ein_offener_antrag"
    ON "cockpit"."eingriff" ((CASE art WHEN 'modul-installieren' THEN 'modul' ELSE art END), coalesce(modul_kennung, ''))
    WHERE status IN ('beantragt', 'freigegeben', 'laeuft');

CREATE FUNCTION "cockpit"."eingriff_installation_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."art" = 'modul-installieren' AND NOT EXISTS (
            SELECT 1
              FROM "cockpit"."modul_pruefung" p
             WHERE p."id" = NEW."pruefung_id"
               AND p."status" = 'geprueft'
               AND p."manifest"->>'kennung' = NEW."modul_kennung"
        ) THEN
            RAISE EXCEPTION 'eingriff_ohne_pruefung: Installiert wird nur, was geprueft ist, unter der Kennung des Manifests';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW."pruefung_id" IS DISTINCT FROM OLD."pruefung_id" THEN
        RAISE EXCEPTION 'eingriff_unveraenderlich: Die Pruefung steht nach dem Antrag fest';
    END IF;

    IF NEW."art" = 'modul-installieren' AND OLD."status" = 'laeuft' AND NEW."status" = 'erledigt' AND NOT EXISTS (
        SELECT 1
          FROM "cockpit"."modul" m
          JOIN "cockpit"."modul_pruefung" p ON p."id" = NEW."pruefung_id"
         WHERE m."kennung" = NEW."modul_kennung"
           AND m."aktiv"
           AND m."inhalt_summe" = p."inhalt_summe"
    ) THEN
        RAISE EXCEPTION 'eingriff_ohne_beleg: Erledigt ist eine Installation erst, wenn die aktive Version die gepruefte Inhaltssumme traegt';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "eingriff_installation" BEFORE INSERT OR UPDATE ON "cockpit"."eingriff"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."eingriff_installation_pruefen"();

ALTER TABLE "cockpit"."modul"
    ADD COLUMN "paket_version" text,
    ADD COLUMN "inhalt_summe" text,
    ADD COLUMN "view_schema" text,
    ADD CONSTRAINT "modul_inhalt_summe_form" CHECK ("inhalt_summe" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "modul_view_schema_nicht_leer" CHECK (btrim("view_schema") <> ''),
    -- Ein installiertes Modul hat ein eigenes Schema; Bestandsmodule tragen NULL.
    ADD CONSTRAINT "modul_view_schema_eigenes" CHECK ("view_schema" NOT IN ('cockpit', 'public', 'information_schema') AND "view_schema" !~ '^pg_');

CREATE OR REPLACE FUNCTION "cockpit"."modul_pruefen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."kennung" IS DISTINCT FROM OLD."kennung"
       OR NEW."version" IS DISTINCT FROM OLD."version"
       OR NEW."block" IS DISTINCT FROM OLD."block"
       OR NEW."manifest" IS DISTINCT FROM OLD."manifest"
       OR NEW."block_roh" IS DISTINCT FROM OLD."block_roh"
       OR NEW."pruefsumme" IS DISTINCT FROM OLD."pruefsumme"
       OR NEW."herkunft" IS DISTINCT FROM OLD."herkunft"
       OR NEW."eingespielt_am" IS DISTINCT FROM OLD."eingespielt_am"
       OR NEW."eingespielt_von" IS DISTINCT FROM OLD."eingespielt_von"
       OR NEW."paket_version" IS DISTINCT FROM OLD."paket_version"
       OR NEW."inhalt_summe" IS DISTINCT FROM OLD."inhalt_summe"
       OR NEW."view_schema" IS DISTINCT FROM OLD."view_schema"
    THEN
        RAISE EXCEPTION 'modul_unveraenderlich: Eine eingespielte Version aendert sich nicht; eine neue Version kommt als neue Zeile';
    END IF;
    RETURN NEW;
END;
$$;

INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('modul_pruefung_angefragt'), ('modul_installation_beantragt'), ('modul_installiert'), ('modul_installation_fehlgeschlagen')
ON CONFLICT (art) DO NOTHING;
