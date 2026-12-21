-- COPI-268: Anmeldung nur mit Passkey, ohne E-Mail und Passwort.
--
-- Auf `/anmelden` holt der Browser Optionen ohne `allowCredentials`: das Gerät bietet seine Passkeys für diese Domain
-- an (auffindbare Passkeys), und erst die Antwort sagt, wessen Konto es ist. Die Challenge gehört deshalb zu keinem
-- Konto und keinem Anmeldevorgang (anders als 0013 und 0042) — sie steht in einer eigenen Tabelle.
--
-- Gefunden wird sie über sich selbst: das Gerät signiert sie in `clientDataJSON` mit. Einmal verbrauchbar (die Anwendung
-- löscht die Zeile in derselben Anweisung, in der sie sie liest), fünf Minuten gültig. `ip_hash` begrenzt, wie viele
-- offene Challenges eine Adresse gleichzeitig halten kann: Optionen gibt es ohne Anmeldung.
--
-- Technische Kurzzeitdaten wie `anmeldevorgang` und `passkey_vorgang`: ohne `nie_loeschen`-Sperre (0025), abgelaufene
-- Zeilen werden gelöscht.
CREATE TABLE "cockpit"."passkey_direkt" (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    challenge   text        NOT NULL,
    ip_hash     text        NOT NULL,
    erstellt_am timestamptz NOT NULL DEFAULT now(),
    ablauf_am   timestamptz NOT NULL
);

CREATE UNIQUE INDEX passkey_direkt_challenge_idx ON "cockpit"."passkey_direkt" (challenge);
CREATE INDEX passkey_direkt_ip_hash_idx ON "cockpit"."passkey_direkt" (ip_hash, erstellt_am);
CREATE INDEX passkey_direkt_ablauf_am_idx ON "cockpit"."passkey_direkt" (ablauf_am);
