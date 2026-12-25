-- COPI-261: was ein Start des Cockpits über den Code der Module meldet (`module/code/meldung-speicher.ts`).
--
-- Nur angehängt. Je Start (`start_id`) eine Zeile je Modul des Stands, danach eine mit `kennung` NULL: dieser Start lauscht. Der
-- Installer liest daran, ob ein umgeschalteter Stand läuft. `stand_nummer` ist die Nummer aus `stand.json`, leer ohne Stand.
-- Außer dem Eigentümer hat keine Rolle ein Recht, auch keins aus `ALTER DEFAULT PRIVILEGES`.
CREATE TABLE "cockpit"."modul_code_meldung" (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    start_id      uuid        NOT NULL,
    stand_nummer  text        NOT NULL,
    kennung       text,
    inhalt_summe  text,
    status        text,
    grund         text,
    gemeldet_am   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT modul_code_meldung_stand_nummer_form CHECK (char_length(stand_nummer) <= 100),
    CONSTRAINT modul_code_meldung_kennung_form CHECK (kennung ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT modul_code_meldung_inhalt_summe_form CHECK (inhalt_summe ~ '^[0-9a-f]{64}$'),
    CONSTRAINT modul_code_meldung_status_wert CHECK (status IN ('geladen', 'gescheitert')),
    CONSTRAINT modul_code_meldung_modul_ganz CHECK (num_nulls(kennung, inhalt_summe, status) IN (0, 3)),
    CONSTRAINT modul_code_meldung_grund_nur_gescheitert CHECK ((grund IS NOT NULL) = (status IS NOT DISTINCT FROM 'gescheitert')),
    CONSTRAINT modul_code_meldung_grund_form CHECK (char_length(grund) BETWEEN 1 AND 1000)
);

CREATE INDEX "modul_code_meldung_stand" ON "cockpit"."modul_code_meldung" (stand_nummer, id DESC);

CREATE TRIGGER "modul_code_meldung_nur_neu" BEFORE UPDATE ON "cockpit"."modul_code_meldung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."modul_ablage_nur_anhaengen"();
CREATE TRIGGER "modul_code_meldung_nie_loeschen" BEFORE DELETE ON "cockpit"."modul_code_meldung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

DO $$
DECLARE
    fremd text;
BEGIN
    FOR fremd IN
        SELECT DISTINCT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END
          FROM pg_class c, aclexplode(c.relacl) a
         WHERE c.oid = '"cockpit"."modul_code_meldung"'::regclass AND a.grantee <> c.relowner
    LOOP
        EXECUTE format('REVOKE ALL ON TABLE "cockpit"."modul_code_meldung" FROM %s', fremd);
    END LOOP;
END;
$$;
