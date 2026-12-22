-- Modul „Kundengewinnung" (COPI-265): die Kennzahlen-View zum Block `docs/beispiele/kundengewinnung.cockpit.yaml`
-- (Ansichtstyp `kennzahlen` mit `quoten` und verborgenen Spalten, `docs/modul-vertrag.md`).
--
-- Die Beispieldaten stehen direkt in der View, erfunden und ohne eigene Tabelle; ein echtes Modul liest hier seine
-- Fachtabelle. Die Tage zählen vom heutigen Tag zurück (`CURRENT_DATE`). Eine Zeile je Tag, Bereich und Kanal — das
-- Cockpit summiert selbst je Zeitraum und Aufteilung.
--
-- `leads_kennung` und `auftraege_kennung` sind die Leads und Aufträge, die einer Anzeige zugeordnet sind (sie tragen die
-- Kennung der Kampagne). Nur durch sie lassen sich die Kosten ehrlich teilen: `wert` (die Ausgaben) gehört zu den
-- Anzeigen, `leads` und `auftraege` zählen auch Eingänge ohne Kennung. Der Block verbirgt beide Spalten, sie dienen nur
-- als Nenner der Quoten.
--
-- Alle Zahlen als `numeric`, alle Aufteilungen als `text` (der Vertrag prüft die Typen genau).
CREATE VIEW cockpit.v_modul_kundengewinnung AS
SELECT (CURRENT_DATE - t.vor_tagen)::date AS tag,
       t.wert::numeric AS wert,
       t.leads::numeric AS leads,
       t.termine::numeric AS termine,
       t.angebote::numeric AS angebote,
       t.auftraege::numeric AS auftraege,
       t.umsatz::numeric AS umsatz,
       t.leads_kennung::numeric AS leads_kennung,
       t.auftraege_kennung::numeric AS auftraege_kennung,
       t.bereich::text AS bereich,
       t.kanal::text AS kanal
  FROM (VALUES
         (0,  'Nord', 'Suche',  100, 2,  0, 0, 0,    0, 1, 0),
         (1,  'Nord', 'Suche',  100, 10, 3, 2, 1, 1000, 9, 1),
         (2,  'Süd',  'Social',  60, 5,  1, 1, 1,  500, 3, 1),
         (8,  'Nord', 'Suche',   80, 9,  2, 1, 1,  800, 8, 1),
         (9,  'Süd',  'Social',  40, 3,  0, 0, 0,    0, 2, 0),
         (40, 'Nord', 'Social',  70, 6,  2, 1, 1,  600, 5, 1)
       ) AS t (vor_tagen, bereich, kanal, wert, leads, termine, angebote, auftraege, umsatz, leads_kennung, auftraege_kennung);
