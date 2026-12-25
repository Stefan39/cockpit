-- Nimmt 0089 zurück. Der Stand der Lizenzen geht verloren — ein Werkzeug für die Entwicklung, kein Weg im Betrieb.
DROP TABLE "cockpit"."modul_lizenz";
DROP TABLE "cockpit"."lizenz_pruefung";
DROP TABLE "cockpit"."modul_lizenz_meldung";

DROP INDEX "cockpit"."ereignis_glocke_modul";
CREATE INDEX "ereignis_glocke_modul" ON "cockpit"."ereignis" (ausgeloest_am DESC, id DESC)
    WHERE (schluessel NOT LIKE 'kern.%' OR schluessel IN ('kern.modul-update', 'kern.modul-code-gestoert', 'kern.update-fehlgeschlagen')) AND schwere IN ('achtung', 'stoerung');

DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art = 'modul_lizenz_angefordert'
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
