-- COPI-261: Module zum Kauf und zur Miete (G7).
--
--   1. **`cockpit.modul_lizenz`:** je Modul der letzte Stand aus der Lizenzdatei des Kunden, nur vom Installer geschrieben. Eine
--      Störung beim Lesen ändert nichts daran; `gelesen_am` rückt nur vor, wenn die Datei gelesen ist und das Modul nennt.
--   2. **`cockpit.lizenz_pruefung`:** genau eine Zeile zum Lesen selbst: letzter Versuch, letztes gelungene Lesen, die Kennungen der
--      zuletzt gelesenen Datei, die Störung als fester Satz und der Wunsch „Jetzt prüfen“. Weder Schlüssel noch Antworttext.
--   3. **`cockpit.modul_lizenz_meldung`:** was schon als `kern.modul-miete` gemeldet ist, je Modul und Stufe; nur vom Cockpit.
--   4. Die Glocke liest auch `kern.modul-miete` (Teilindex aus 0075).
--
-- An den Tabellen hat außer dem Eigentümer keine Rolle ein Recht, auch keins aus `ALTER DEFAULT PRIVILEGES`.

CREATE TABLE "cockpit"."modul_lizenz" (
    modul_kennung text        PRIMARY KEY,
    art           text        NOT NULL,
    -- Der letzte bezahlte Tag einer gekündigten Miete.
    bis           date,
    gelesen_am    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT modul_lizenz_modul_form CHECK (modul_kennung ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT modul_lizenz_art_bekannt CHECK (art IN ('kauf', 'miete')),
    CONSTRAINT modul_lizenz_kauf_ohne_ende CHECK (art = 'miete' OR bis IS NULL)
);

CREATE TABLE "cockpit"."lizenz_pruefung" (
    id             boolean     PRIMARY KEY DEFAULT true,
    versucht_am    timestamptz,
    gelesen_am     timestamptz,
    genannt        text[]      NOT NULL DEFAULT '{}',
    fehler         text,
    angefordert_am timestamptz,
    CONSTRAINT lizenz_pruefung_genau_eine_zeile CHECK (id),
    CONSTRAINT lizenz_pruefung_fehler_form CHECK (char_length(fehler) BETWEEN 1 AND 500)
);

-- `stufe`: `ende:`, `bald:` oder `ruht:` mit dem Datum, zu dem sie gehört; ein neues Datum meldet neu.
CREATE TABLE "cockpit"."modul_lizenz_meldung" (
    modul_kennung text        NOT NULL,
    stufe         text        NOT NULL,
    gemeldet_am   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (modul_kennung, stufe)
);

CREATE TRIGGER "modul_lizenz_meldung_nie_loeschen" BEFORE DELETE ON "cockpit"."modul_lizenz_meldung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "modul_lizenz_nie_loeschen" BEFORE DELETE ON "cockpit"."modul_lizenz"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();
CREATE TRIGGER "lizenz_pruefung_nie_loeschen" BEFORE DELETE ON "cockpit"."lizenz_pruefung"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

DO $$
DECLARE
    fremd record;
BEGIN
    FOR fremd IN
        SELECT DISTINCT c.relname AS tabelle,
               CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END AS empfaenger
          FROM pg_class c, aclexplode(c.relacl) a
         WHERE c.oid IN ('"cockpit"."modul_lizenz"'::regclass, '"cockpit"."lizenz_pruefung"'::regclass, '"cockpit"."modul_lizenz_meldung"'::regclass)
           AND a.grantee <> c.relowner
    LOOP
        EXECUTE format('REVOKE ALL ON TABLE "cockpit".%I FROM %s', fremd.tabelle, fremd.empfaenger);
    END LOOP;
END;
$$;

INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('modul_lizenz_angefordert')
ON CONFLICT (art) DO NOTHING;

-- Die Bedingung steht wörtlich wie in `modulGlockenEreignisseLesen`, damit Postgres den Index nimmt.
DROP INDEX "cockpit"."ereignis_glocke_modul";
CREATE INDEX "ereignis_glocke_modul" ON "cockpit"."ereignis" (ausgeloest_am DESC, id DESC)
    WHERE (schluessel NOT LIKE 'kern.%' OR schluessel IN ('kern.modul-update', 'kern.modul-code-gestoert', 'kern.update-fehlgeschlagen', 'kern.modul-miete')) AND schwere IN ('achtung', 'stoerung');
