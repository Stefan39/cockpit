-- COPI-270: Berichtigt den Preis für Cache-Lesen bei Claude Sonnet 5.5. 0032 trug 0,20 USD je Million Tokens ein (0,1-fach
-- des Eingabepreises), die Preisliste nennt das 0,05-fache, also 0,10 USD, geprüft am 22.12.2026.
--
--   * Die Zeile wird berichtigt statt durch eine neue mit späterem Beginn ersetzt: Der Preis gilt rückwirkend ab dem
--     Start der Erfassung (Entscheidung Stefan, 22.12.2026). Seit wann die Liste 0,10 USD nennt, ist nicht belegt.
--   * Alle übrigen Preise der Zeile stimmen.
--
-- Die vorhandenen Einsätze rechnet der Trigger `preis_nachrechnen` (0058) mit dieser Anweisung selbst nach.
UPDATE "cockpit"."preis"
   SET cache_lesen = 0.10, geprueft_am = '2026-12-22'
 WHERE modell = 'claude-sonnet-5-5' AND cache_lesen = 0.20;
