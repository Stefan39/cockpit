-- COPI-261: `kern.update-fehlgeschlagen` in der Glocke (`modulGlockenEreignisseLesen`).

-- Die Bedingung steht wörtlich wie in der Abfrage, damit Postgres den Index nimmt.
DROP INDEX "cockpit"."ereignis_glocke_modul";
CREATE INDEX "ereignis_glocke_modul" ON "cockpit"."ereignis" (ausgeloest_am DESC, id DESC)
    WHERE (schluessel NOT LIKE 'kern.%' OR schluessel IN ('kern.modul-update', 'kern.modul-code-gestoert', 'kern.update-fehlgeschlagen')) AND schwere IN ('achtung', 'stoerung');
