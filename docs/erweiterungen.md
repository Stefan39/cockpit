# Der Kern als Abhängigkeit (COPI-250)

Eigene Seiten kommen als [Modul mit Code](modul-code.md) ins Cockpit; den früheren Erweiterungspunkt
(`Erweiterung`, `cockpitStarten(erweiterungen)`) gibt es nicht mehr (COPI-261). Ein Projekt, das den Kern braucht, etwa ein Modul
für seine Tests oder Typen, bindet ihn als Paket ein. Der Kern heißt `@stefan39/cockpit`, ist per Git-Tag installierbar und ist
kein veröffentlichtes npm-Paket.

```jsonc
// package.json des Verbrauchers
"dependencies": { "@stefan39/cockpit": "github:Stefan39/cockpit#v1.2.0" }
```

**Was `npm install` tut:** Nach dem Holen läuft `prepare` des Kerns (`scripts/kern-vorbereiten.mjs`) und baut `dist/` mit den
Typdateien und die Assets (Stylesheet, Schriften), denn beides liegt nicht im Repo. Der Verbraucher braucht dafür weder
TypeScript-Konfiguration des Kerns noch Tailwind. Im Kern selbst und im Dockerfile tut `prepare` nichts.

**Schnittstelle (`exports` in `package.json`):**

| Pfad | Inhalt |
| --- | --- |
| `@stefan39/cockpit` | der Einstieg `dist/server/index.js` (`cockpitStarten`, `istEinstieg`) |
| `@stefan39/cockpit/<ordner>/<datei>` | jedes übersetzte Modul aus `src/`, mit Typen, ohne Endung: `…/modul-api`, `…/pipeline/queue` |
| `@stefan39/cockpit/testen/<datei>` | die Testhilfen des Kerns (`hilfen`, `testdatenbank`, `global-setup`) als TypeScript-Quelle, nur für Tests |
| `@stefan39/cockpit/testen/fach-migrationen` | der Einspieler für Fachmigrationen (`scripts/dev/fach-migrationen.ts`), nur für Tests |

Eine Stabilitätszusage gibt es für das, was in diesem Dokument und in [`docs/modul-vertrag.md`](modul-vertrag.md) steht
(`modul-api`, `navigationFuerZugang`, die Agenten-API); der übrige Teil der Pfade ist die Fläche, die Module und ihre Tests
bisher brauchen, und kann sich mit einer Minor-Version ändern. Die Verbraucher heben den Tag deshalb nur über einen PR mit
voller CI an.

**Tests des Verbrauchers** brauchen: die Datenbank-Einrichtung des Kerns als `globalSetup`
(`node_modules/@stefan39/cockpit/test/global-setup.ts`, braucht `tsx` als Entwicklungsabhängigkeit; die Testhilfe `hilfen` liest
QR-Codes und braucht `jsqr` als Entwicklungsabhängigkeit), `server.deps.inline` für
`@stefan39/cockpit` in der Vitest-Konfiguration.
