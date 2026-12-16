-- Nimmt 0074 zurück. Alle Erfassungen gehen verloren — ein Werkzeug für die Entwicklung, kein Weg im Betrieb (wie 0045).
-- Hat ein Zugang schon das Recht `modul_schreiben`, scheitert der Rückweg laut an `api_token_scopes_bekannt`, statt ihn
-- zu verfälschen (wie 0051). Die Protokollarten nur, soweit kein Eintrag sie nutzt (0019).
ALTER TABLE "cockpit"."api_token"
    DROP CONSTRAINT "api_token_scopes_bekannt",
    ADD CONSTRAINT "api_token_scopes_bekannt" CHECK (
        cardinality(scopes) > 0
        AND scopes <@ ARRAY['befund_schreiben', 'agenten_schreiben', 'eingriff_verwalten', 'chat_antworten', 'zustand_lesen', 'vorgang_lesen', 'verbrauch_schreiben', 'verbrauch_lesen', 'pipeline_verwalten']::text[]
    );

DROP TABLE "cockpit"."erfassung";
DROP FUNCTION "cockpit"."erfassung_pruefen"();

DELETE FROM "cockpit"."protokoll_art" a
 WHERE a.art IN ('erfassung_angelegt', 'erfassung_uebernommen', 'erfassung_verworfen')
   AND NOT EXISTS (SELECT 1 FROM "cockpit"."protokoll" p WHERE p.art = a.art);
