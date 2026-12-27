-- COPI-279: Lücken bei Zugängen und Rechten. Nur zwei Protokollarten:
--   * `einladung_zurueckgezogen`: eine offene Einladung zurückgezogen oder mit dem Konto ihres Absenders verfallen;
--   * `sitzungen_beendet`: andere Sitzungen eines Kontos beendet.

INSERT INTO "cockpit"."protokoll_art" (art)
VALUES ('einladung_zurueckgezogen'), ('sitzungen_beendet')
ON CONFLICT (art) DO NOTHING;
