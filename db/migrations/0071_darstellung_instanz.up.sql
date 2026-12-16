-- Cockpit 2.0, Etappe 2b (COPI-259, Punkt 81): „Wie Instanz“ unter Mein Konto. Wer eine eigene Wahl getroffen hat, kann sie
-- zurücknehmen und dem Standard der Instanz folgen. Weil `konto_darstellung` nur angehängt wird (0064), ist das eine neue Zeile
-- mit `modus = 'instanz'`: sie gilt wie „keine eigene Wahl“. Die Tabelle der Instanz (`darstellung_standard`) bleibt, wie sie ist.

ALTER TABLE "cockpit"."konto_darstellung" DROP CONSTRAINT "konto_darstellung_modus";
ALTER TABLE "cockpit"."konto_darstellung" ADD CONSTRAINT "konto_darstellung_modus" CHECK (modus IN ('hell', 'dunkel', 'system', 'instanz'));
