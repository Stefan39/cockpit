-- Nimmt 0080 zurück: Cache-Lesen bei Claude Sonnet 5.5 kostet wieder 0,20 USD je Million Tokens wie in 0032. Der Trigger
-- `preis_nachrechnen` (0058) rechnet die Einsätze neu.
UPDATE "cockpit"."preis"
   SET cache_lesen = 0.20, geprueft_am = '2026-09-30'
 WHERE modell = 'claude-sonnet-5-5' AND cache_lesen = 0.10;
