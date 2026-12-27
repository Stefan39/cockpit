-- COPI-279: Lücken bei Zugängen und Rechten.
--
-- `zugang_wiederherstellung.ausgestellt_von`: wer den Link in der Oberfläche ausgestellt hat (am Server: leer). Mit dem Konto
-- verfallen die Links, die es für andere ausgestellt hat.
--
-- Zwei Protokollarten:
--   * `einladung_zurueckgezogen`: eine offene Einladung zurückgezogen oder mit dem Konto ihres Absenders verfallen;
--   * `sitzungen_beendet`: andere Sitzungen eines Kontos beendet.

ALTER TABLE "cockpit"."zugang_wiederherstellung"
    ADD COLUMN "ausgestellt_von" text NULL REFERENCES "cockpit"."user" ("id");

INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('einladung_zurueckgezogen'), ('sitzungen_beendet')
ON CONFLICT (art) DO NOTHING;
