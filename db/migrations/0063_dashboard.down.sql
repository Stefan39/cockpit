-- Nimmt 0063 zurück: alle Dashboards, Freigaben, Widgets und Startwahlen gehen verloren — ein Werkzeug für die
-- Entwicklung, kein Weg im Betrieb (wie 0062).
DROP TABLE "cockpit"."start_dashboard";
DROP TABLE "cockpit"."dashboard_widget";
DROP TABLE "cockpit"."dashboard_teilen";
DROP TABLE "cockpit"."dashboard";
DROP FUNCTION "cockpit"."start_dashboard_bleibt"();
DROP FUNCTION "cockpit"."dashboard_widget_pruefen"();
DROP FUNCTION "cockpit"."dashboard_teilen_pruefen"();
DROP FUNCTION "cockpit"."dashboard_pruefen"();
