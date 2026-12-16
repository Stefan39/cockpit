-- Cockpit 2.0, Etappe 2b (COPI-259, E10): der Ersteinrichtungs-Assistent. Eine Tabelle, nur angehängt und nie gelöscht (0025,
-- Vorlage 0050 und 0065):
--
--   `cockpit.einrichtung_schritt`: ein erledigter Schritt der Ersteinrichtung. `weg` sagt, wie er erledigt wurde: `assistent`
--   (ein Betreuer hat ihn im Assistenten bestätigt oder übersprungen, `erledigt_von`) oder `migration` (die Instanz bestand schon,
--   `erledigt_von` leer). `art` unterscheidet `erledigt` von `uebersprungen` (nur optionale Schritte). Ein Schritt steht höchstens
--   einmal je Art in der Tabelle; die erste Zeile gilt.
--
-- Umstieg: Hat die Instanz schon einen aktivierten Benutzer, gelten die Pflichtschritte (Domain, SMTP) als erledigt, der
-- Assistent erscheint dort nie. Eine frische Instanz hat keinen aktivierten Benutzer; der Betreuer des Erststarts sieht ihn.

CREATE TABLE "cockpit"."einrichtung_schritt" (
    id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    schritt      text        NOT NULL,
    erledigt_von text        NULL REFERENCES "cockpit"."user" ("id"),
    weg          text        NOT NULL,
    art          text        NOT NULL DEFAULT 'erledigt',
    erledigt_am  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT einrichtung_schritt_bekannt CHECK (schritt IN ('domain', 'passkey', 'smtp', 'ki-system', 'kanaele', 'betriebs-admin')),
    CONSTRAINT einrichtung_schritt_weg_bekannt CHECK (weg IN ('assistent', 'migration')),
    CONSTRAINT einrichtung_schritt_art_bekannt CHECK (art IN ('erledigt', 'uebersprungen')),
    -- Ein Betreuer hat ihn erledigt (`assistent`) oder die Migration (ohne Konto).
    CONSTRAINT einrichtung_schritt_weg_passt CHECK ((weg = 'assistent') = (erledigt_von IS NOT NULL))
);

CREATE UNIQUE INDEX "einrichtung_schritt_einmal" ON "cockpit"."einrichtung_schritt" (schritt);

CREATE FUNCTION "cockpit"."einrichtung_schritt_nur_anhaengen"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'einrichtung_schritt_nur_anhaengen: Ein erledigter Schritt wird nie geaendert';
END;
$$;

CREATE TRIGGER "einrichtung_schritt_nur_neu" BEFORE UPDATE ON "cockpit"."einrichtung_schritt"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."einrichtung_schritt_nur_anhaengen"();
CREATE TRIGGER "einrichtung_schritt_nie_loeschen" BEFORE DELETE ON "cockpit"."einrichtung_schritt"
    FOR EACH ROW EXECUTE FUNCTION "cockpit"."nie_loeschen"();

-- Umstieg bestehender Instanzen: mindestens ein aktivierter Benutzer, dann sind die Pflichtschritte erledigt.
INSERT INTO "cockpit"."einrichtung_schritt" (schritt, weg)
SELECT s.schritt, 'migration'
  FROM (VALUES ('domain'), ('smtp')) AS s (schritt)
 WHERE EXISTS (SELECT 1 FROM "cockpit"."user" WHERE aktiviert_am IS NOT NULL);
