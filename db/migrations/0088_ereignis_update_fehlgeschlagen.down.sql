-- Nimmt 0088 zurück.
DROP INDEX "cockpit"."ereignis_glocke_modul";
CREATE INDEX "ereignis_glocke_modul" ON "cockpit"."ereignis" (ausgeloest_am DESC, id DESC)
    WHERE (schluessel NOT LIKE 'kern.%' OR schluessel IN ('kern.modul-update', 'kern.modul-code-gestoert')) AND schwere IN ('achtung', 'stoerung');
