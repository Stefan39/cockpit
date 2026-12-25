-- COPI-261: `kern.modul-code-gestoert` in der Glocke (`modulGlockenEreignisseLesen`) und die Suche nach dem letzten Zustand eines Moduls
-- (`status/modul-code-melden.ts`).

-- Die Bedingung steht wörtlich wie in der Abfrage, damit Postgres den Index nimmt.
DROP INDEX "cockpit"."ereignis_glocke_modul";
CREATE INDEX "ereignis_glocke_modul" ON "cockpit"."ereignis" (ausgeloest_am DESC, id DESC)
    WHERE (schluessel NOT LIKE 'kern.%' OR schluessel IN ('kern.modul-update', 'kern.modul-code-gestoert')) AND schwere IN ('achtung', 'stoerung');

CREATE INDEX "modul_code_meldung_kennung" ON "cockpit"."modul_code_meldung" (kennung, id DESC);
