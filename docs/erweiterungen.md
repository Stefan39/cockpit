# Erweiterungen im Cockpit-Kern (COPI-193)

Der Kern hat **einen** neutralen Erweiterungspunkt: Ein Modul kann Routen und einen Navigationseintrag anmelden, ohne
dass der Kern es kennt. Beschlossen in COPI-191 (Option B, Entscheidung Stefan, 21.10.2026). Im Kundenimage ist die Liste
der Erweiterungen leer: dann gibt es keine zusätzliche Route, keinen zusätzlichen Haken und keinen zusätzlichen
Navigationseintrag, das Kundenverhalten ändert sich nicht.

Der Kern kennt für Erweiterungen weder einen Schalter noch ein dynamisches `import()`. Die Erweiterungen kommen als Liste über
`AppAbhaengigkeiten.erweiterungen` in `buildApp`; wer sie übergibt (ein Projekt, das den Kern erweitert, etwa mit eigenen Seiten), baut den Einstieg selbst. Das Kundenimage startet über `dist/server/index.js` ohne Erweiterungen; ein erweiterndes Projekt ruft `cockpitStarten(erweiterungen)` aus demselben Modul auf.
Mit `COCKPIT_MODULVERZEICHNIS` startet `cockpitStarten` genau diesen Einstieg noch einmal als Kind ([Aufseher](modul-code.md#laden-und-aufseher)): Was der
Einstieg außerhalb des Aufrufs tut, läuft dann in beiden Prozessen, und nichts davon darf einen Port belegen. Auch was er statisch
importiert, lädt der Aufseher mit und hält es dauerhaft im Speicher: Erweiterungen mit schweren Abhängigkeiten lädt ein Einstieg
besser erst per `import()`, wenn er sie übergibt.
Code: `src/server/erweiterungen.ts`, Test: `test/erweiterungen.test.ts`.

## Eine Erweiterung

```ts
const erweiterung: Erweiterung = {
  kennung: 'beispiel',                 // eindeutig; markiert den Eintrag in der Navigation
  recht: 'update_beantragen',          // jede Route und der Eintrag verlangen dieses Recht (hatRecht)
  navigation: { text: 'Beispiel', href: '/beispiel' },   // höchstens ein Eintrag, optional; optional `gruppe: { kennung, name }`
  plugin: async (kapsel, { zugangLesen }) => {
    kapsel.get('/beispiel', async (request, reply) => {
      const nav = navigationFuerZugang('modul', await zugangLesen(request), request.url);
      return reply.type('text/html; charset=utf-8').send(await kapsel.render('seite.eta', { titel: 'Beispiel', nav }));
    });
  },
};
```

Das Plugin bekommt eine gekapselte Fastify-Instanz und als Optionen den Zugangsleser des Kerns. Dessen Zugang trägt die
Einträge der Erweiterungen; `navigationFuerZugang('modul', zugang, request.url)` markiert den eigenen Eintrag (der Eintrag mit
dem längsten passenden Pfad-Präfix).

## Was der Kern erzwingt

| Regel | Wirkung |
| --- | --- |
| nur `GET` und `HEAD` | Jede andere Methode lässt den Start scheitern (`app.ready()` wirft, der `onRoute`-Wächter der Kapsel). |
| kein `/pipeline`, kein `/intern`, keine Sammelroute | Pfade, die in **irgendeiner** Schreibweise (`/INTERN`, `/%69ntern`, `/intern%2Fx`) auf die maschinellen Schnittstellen zeigen, und jeder Pfad mit `*` lassen den Start scheitern. Das Tor lässt diese beiden Bereiche ohne Sitzung durch, dort darf keine Erweiterung liegen. Ebenso ein Parameter im ersten Pfadsegment. |
| hinter dem Tor | Die Routen liegen wie jede geschützte Route hinter Sitzung und zweitem Faktor: anonym Umleitung auf `/anmelden`, ohne zweiten Faktor auf `/zwei-faktor`. |
| Recht | Wer das Recht nicht hat, bekommt dieselbe neutrale 404 wie überall und sieht keinen Eintrag. |
| ein Eintrag | Höchstens einer je Erweiterung; sein Ziel unterliegt denselben Pfadregeln. Kennungen sind eindeutig. |

## Navigation

- Der Eintrag steht in der Gruppe „Erweiterungen" der Seitennavigation (Kennung `erweiterungen`). Mit `navigation.gruppe: { kennung, name }`
  bringt die Erweiterung eine eigene Gruppe mit (das private Image: `{ kennung: 'pipeline', name: 'Pipeline' }`). Name, Reihenfolge und
  Standard (offen oder zu) einer Gruppe stellt die Verwaltung ein.
- Jede Erweiterung ist ein eigenes Modul der Navigation mit der Kennung `erweiterung.<kennung>`; die Verwaltung kann sie einzeln in
  eine andere Gruppe verschieben. Deshalb darf die Kennung nur aus `a-z`, `0-9` und `-` bestehen (höchstens 40 Zeichen); der Start scheitert sonst.
- Ein von außen gereichter Zugangsleser (Tests, `AppAbhaengigkeiten.zugangLesen`) ersetzt nur den innersten Leser: Rollen, Vertretung,
  Ansicht als Rolle und die Navigationsgruppen legt `buildApp` auch um ihn (Gruppen und Rollen brauchen `pool`).
- Mobil liegt dieselbe Navigation in der Schublade, die der Menüknopf in der Kopfzeile öffnet.
- Symbol: keins; Einträge der Gruppen sind reiner Text mit optionaler Zahl.
- Ohne Erweiterung gibt es die Gruppe nicht; der Nachweis ist ein Test (`test/erweiterungen.test.ts`).

## Der Kern als Abhängigkeit (COPI-250)

Ein eigenes Projekt, das den Kern erweitert (etwa ein Image mit eigenen Seiten), bindet ihn als Paket ein. Der Kern
heißt `@stefan39/cockpit`, ist per Git-Tag installierbar und ist kein veröffentlichtes npm-Paket.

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
| `@stefan39/cockpit/<ordner>/<datei>` | jedes übersetzte Modul aus `src/`, mit Typen, ohne Endung: `…/server/erweiterungen`, `…/pipeline/queue` |
| `@stefan39/cockpit/testen/<datei>` | die Testhilfen des Kerns (`hilfen`, `testdatenbank`, `global-setup`) als TypeScript-Quelle, nur für Tests |
| `@stefan39/cockpit/testen/fach-migrationen` | der Einspieler für Fachmigrationen (`scripts/dev/fach-migrationen.ts`), nur für Tests |

Eine Stabilitätszusage gibt es für das, was in diesem Dokument und in [`docs/modul-vertrag.md`](modul-vertrag.md) steht
(`Erweiterung`, `navigationFuerZugang`, die Agenten-API); der übrige Teil der Pfade ist die Fläche, die bisher erweiternde
Projekte brauchen, und kann sich mit einer Minor-Version ändern. Die Verbraucher heben den Tag deshalb nur über einen PR mit
voller CI an.

**Zur Laufzeit im Image:** Ein erweiterndes Image ist der Kern plus die eigenen Dateien (etwa `dist/<name>/`, `views/<name>/`). Weil der
Kern ein `exports`-Feld und einen Namen hat, finden die übersetzten Dateien ihn über die Selbstreferenz `@stefan39/cockpit/...`;
ein Link in `node_modules` ist nicht nötig. Die Ansichten der Erweiterung liegen unter `views/<name>/`, denn der Renderer
des Kerns liest nur sein eigenes `views/`.

**Tests des Verbrauchers** brauchen: die Datenbank-Einrichtung des Kerns als `globalSetup`
(`node_modules/@stefan39/cockpit/test/global-setup.ts`, braucht `tsx` als Entwicklungsabhängigkeit; die Testhilfe `hilfen` liest
QR-Codes und braucht `jsqr` als Entwicklungsabhängigkeit), `server.deps.inline` für
`@stefan39/cockpit` in der Vitest-Konfiguration und einen Link vom eigenen `views/<name>/` nach
`node_modules/@stefan39/cockpit/views/<name>`, damit der Renderer des Kerns die Ansichten findet.
