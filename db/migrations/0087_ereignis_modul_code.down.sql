-- Nimmt 0087 zurück.
DROP INDEX "cockpit"."modul_code_meldung_kennung";

DROP INDEX "cockpit"."ereignis_glocke_modul";
CREATE INDEX "ereignis_glocke_modul" ON "cockpit"."ereignis" (ausgeloest_am DESC, id DESC)
    WHERE (schluessel NOT LIKE 'kern.%' OR schluessel = 'kern.modul-update') AND schwere IN ('achtung', 'stoerung');
