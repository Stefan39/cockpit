-- COPI-261: Der Installer hebt signierte Pakete auf, damit sich Modulcode ohne die Quelle wiederherstellen lässt.
--
-- `cockpit.modul_paket` hält je Modul höchstens zwei Archive, so wie geholt: den aktiven und den vorigen Stand. Die Plätze werden
-- überschrieben, gelöscht wird nie. Gespeichert wird nur, was der Herausgeber unterschrieben hat; gelesen wird jede Zeile trotzdem
-- wie fremd (`src/installer/paket-speicher.ts`), denn wer die Rolle des Cockpits hat, kann sie ändern.
--
-- An der Tabelle hat außer dem Eigentümer keine Rolle ein Recht, auch keins aus `ALTER DEFAULT PRIVILEGES`.

CREATE TABLE "cockpit"."modul_paket" (
    kennung        text        NOT NULL,
    platz          text        NOT NULL,
    version        text        NOT NULL,
    summe          text        NOT NULL,
    herkunft       text        NOT NULL,
    archiv         bytea       NOT NULL,
    gespeichert_am timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kennung, platz),
    CONSTRAINT modul_paket_kennung_form CHECK (kennung ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT modul_paket_platz_bekannt CHECK (platz IN ('aktiv', 'voriger')),
    CONSTRAINT modul_paket_summe_form CHECK (summe ~ '^[0-9a-f]{64}$'),
    CONSTRAINT modul_paket_archiv_groesse CHECK (octet_length(archiv) <= 5242880)
);

-- Die Archive sind schon gepackt; so versucht Postgres nicht, sie noch einmal zu packen.
ALTER TABLE "cockpit"."modul_paket" ALTER COLUMN archiv SET STORAGE EXTERNAL;

CREATE TRIGGER "modul_paket_nie_loeschen" BEFORE DELETE ON "cockpit"."modul_paket"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

DO $$
DECLARE
    fremd record;
BEGIN
    FOR fremd IN
        SELECT DISTINCT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END AS empfaenger
          FROM pg_class c, aclexplode(c.relacl) a
         WHERE c.oid = '"cockpit"."modul_paket"'::regclass AND a.grantee <> c.relowner
    LOOP
        EXECUTE format('REVOKE ALL ON TABLE "cockpit"."modul_paket" FROM %s', fremd.empfaenger);
    END LOOP;
END;
$$;
