-- Nimmt 0076 zurück: nur der Platz geht verloren; Position und Größe bleiben gültig.
ALTER TABLE "cockpit"."dashboard_widget"
    DROP CONSTRAINT "dashboard_widget_platz_grenzen",
    DROP CONSTRAINT "dashboard_widget_platz_vollstaendig",
    DROP COLUMN "h",
    DROP COLUMN "b",
    DROP COLUMN "y",
    DROP COLUMN "x";
