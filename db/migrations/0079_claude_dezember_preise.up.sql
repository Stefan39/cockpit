-- COPI-270: Preiszeilen für Claude Opus 5.6, Sonnet 5.6 und Fable 5.2. Seit dem 21.12.2026 laufen Claude-Code-Sitzungen
-- mit Opus 5.6; der Jira-Abgleich (JAC-635) meldete am 22.12.2026 22 Einsätze ohne Preis. Sonnet 5.6 und Fable 5.2 kommen
-- vorsorglich mit. Preise je Million Tokens in USD, Listenpreis der API, geprüft am 22.12.2026.
--
--   * Cache-Schreiben 1,25-fach (5 Minuten) bzw. 2-fach (1 Stunde) des Eingabepreises wie in 0032. Cache-Lesen 0,05-fach
--     bei Opus 5.6 und Sonnet 5.6, 0,025-fach bei Fable 5.2.
--   * Keine Staffel nach Prompt-Länge.
--   * Gültig ab 01.12.2026: vor dem ersten Einsatz am 21.12.2026.
--
-- Die Einsätze ohne Preis rechnet der Trigger `preis_nachrechnen` (0058) mit dieser Anweisung selbst nach.
INSERT INTO "cockpit"."preis"
    (modell, waehrung, eingabe, ausgabe, cache_schreiben_5m, cache_schreiben_1h, cache_lesen, gueltig_ab, quelle, geprueft_am)
VALUES
    ('claude-opus-5-6',   'USD', 4, 20,  5,  8, 0.20, '2026-12-01T00:00:00Z',
     'https://platform.claude.com/docs/en/about-claude/pricing', '2026-12-22'),
    ('claude-sonnet-5-6', 'USD', 2, 10, 2.5, 4, 0.10, '2026-12-01T00:00:00Z',
     'https://platform.claude.com/docs/en/about-claude/pricing', '2026-12-22'),
    ('claude-fable-5-2',  'USD', 8, 40, 10, 16, 0.20, '2026-12-01T00:00:00Z',
     'https://platform.claude.com/docs/en/about-claude/pricing', '2026-12-22');
