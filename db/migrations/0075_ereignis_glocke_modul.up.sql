-- Cockpit 2.1, Etappe 3a (COPI-260, E6): Modul-Ereignisse der Schwere `achtung` und `stoerung` erscheinen 7 Tage in der Glocke.
-- Die Glocke liest sie bei jeder angezeigten Seite (`modulGlockenEreignisseLesen`, `ereignisse/speicher.ts`); ohne diesen
-- Teilindex durchliefe die Abfrage die ganze Tabelle `ereignis`, die mit jedem Kern-Ereignis wächst. Die Bedingung steht wörtlich
-- wie in der Abfrage, damit Postgres den Index nimmt.
CREATE INDEX "ereignis_glocke_modul" ON "cockpit"."ereignis" (ausgeloest_am DESC, id DESC)
    WHERE schluessel NOT LIKE 'kern.%' AND schwere IN ('achtung', 'stoerung');
