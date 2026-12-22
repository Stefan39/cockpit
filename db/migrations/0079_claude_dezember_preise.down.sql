-- Nimmt 0079 zurück — ein Werkzeug für die Entwicklung, kein Weg im Betrieb (wie 0053, 0055): die Preiszeilen gehen
-- verloren, Einsätze mit diesen Modellen stehen wieder ohne Preis (Kosten NULL). Erst die Zeilen beenden, dabei rechnet
-- der Trigger `preis_nachrechnen` (0058) die Einsätze neu, dann löschen.
UPDATE "cockpit"."preis" SET gueltig_bis = gueltig_ab + interval '1 second'
 WHERE modell IN ('claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2');

ALTER TABLE "cockpit"."preis" DISABLE TRIGGER "preis_nie_loeschen";
DELETE FROM "cockpit"."preis" WHERE modell IN ('claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2');
ALTER TABLE "cockpit"."preis" ENABLE TRIGGER "preis_nie_loeschen";
