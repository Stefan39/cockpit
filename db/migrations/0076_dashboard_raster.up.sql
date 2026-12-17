-- Cockpit 2.2 (COPI-264): Widgets haben einen Platz auf einem Raster von 12 Spalten: Spalte `x`, Zeile `y`, Breite `b`,
-- Höhe `h` (Zeilen). Nur additiv: `position` und `groesse` bleiben (ältere Leser, Rückweg); `groesse` wird beim Speichern
-- einer Anordnung aus `b`/`h` nachgeführt. Fehlen alle vier (bestehende Widgets), legt das Cockpit sie beim Lesen aus
-- (`flussAnordnung`, wie das bisherige 3-Spalten-Raster) — keine Datenmigration.
--
-- Die Änderbarkeit regelt der Trigger aus 0063: er schützt nur id, dashboard_id und schluessel.

ALTER TABLE "cockpit"."dashboard_widget"
    ADD COLUMN "x" integer NULL,
    ADD COLUMN "y" integer NULL,
    ADD COLUMN "b" integer NULL,
    ADD COLUMN "h" integer NULL,
    ADD CONSTRAINT "dashboard_widget_platz_vollstaendig" CHECK (
        (x IS NULL AND y IS NULL AND b IS NULL AND h IS NULL)
        OR (x IS NOT NULL AND y IS NOT NULL AND b IS NOT NULL AND h IS NOT NULL)
    ),
    ADD CONSTRAINT "dashboard_widget_platz_grenzen" CHECK (
        x IS NULL OR (x BETWEEN 0 AND 11 AND b BETWEEN 1 AND 12 AND x + b <= 12 AND y BETWEEN 0 AND 199 AND h BETWEEN 1 AND 16)
    );
