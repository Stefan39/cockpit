-- Cockpit 2.0, Etappe 2b (COPI-259, Task 10): Erweiterungen haben je eine Modulkennung `erweiterung.<kennung>`, damit die Instanz
-- jede einzeln in eine Gruppe verschieben kann. Die Prüfung der Modulkennung in `nav_modul_gruppe` lässt dafür den Punkt zu.

ALTER TABLE "cockpit"."nav_modul_gruppe" DROP CONSTRAINT "nav_modul_gruppe_modul_form";
ALTER TABLE "cockpit"."nav_modul_gruppe" ADD CONSTRAINT "nav_modul_gruppe_modul_form" CHECK (modul ~ '^[a-z0-9][a-z0-9.-]{0,62}$');
