# Release

[Zurück zum Handbuch](../README.md)

**Ein Release entsteht per Release-PR**. Die Version steht in `package.json`; ein PR hebt sie an, der
Maintainer gibt ihn frei, und erst der Merge veröffentlicht. Danach erledigt `.github/workflows/release.yaml` auf `main` den
Rest: Es prüft die Version, und ist ihr Tag noch nicht da, baut es das Image, pusht es nach GHCR und legt Tag und
GitHub-Release mit Notizen und Digest an. **Tags setzt niemand von Hand** — ein Tag ist das Ergebnis einer
Freigabe, nicht ihr Anfang. Steht die Version schon als Tag, tut der Workflow nichts; eine Version kleiner als das
jüngste Release lehnt er ab (`.github/scripts/release-version.sh`, geprüft in `test/release-version.test.ts`).

**Den Release-PR legt `.github/workflows/release-pr.yaml` von selbst an**. Nach jedem Merge
auf `main` öffnet er `release: X.Y.Z` (die Version per `awk` in `package.json` und beiden Stellen von `package-lock.json`) von `jacomeit-dev[bot]`, mit der Liste der gemergten PRs
seit dem letzten Tag. Ist schon ein Release-PR offen, aktualisiert er dessen Text und bringt den Zweig auf den Stand
von `main`, statt einen zweiten anzulegen.

**Welche Zahl steigt, sagen die Titel der gemergten PRs:** Sind es nur Kleinigkeiten (`fix`, `docs`, `test`, `chore`, `ci`, `build`,
`refactor`, `perf`, `style`, `revert`), steigt die dritte Stelle, etwa 2.13.0 auf 2.13.1. Bei einem `feat`, einem Titel ohne bekannte
Art, einem `!` oder einer neuen Migration steigt die zweite. Kommt zu einem offenen Korrektur-Release eine Neuerung dazu, legt der
Workflow den PR mit der höheren Version neu an und löscht den alten Zweig; damit schließt GitHub auch den alten PR. Eine neue
Hauptversion setzt nur ein Mensch.

Der Maintainer gibt den Release-PR frei und merged ihn; das ist der eine Klick, der
„live gehen“ freigibt. Weil der Release-PR per Merge-Commit gemergt wird, beginnt sein Head-Commit nicht mit
`release: `; deshalb bremst vor allem die Version: Steht in `package.json` eine Version ohne Tag, läuft ein Release,
und es entsteht kein weiterer PR (`.github/scripts/release-pr.sh`, geprüft in `test/release-pr.test.ts`). Hängt ein
Zweig `release/X.Y.Z` ohne offenen PR herum, bricht der Lauf mit dieser Meldung ab: den Zweig löschen.

Der Workflow arbeitet mit dem Installations-Token der App `jacomeit-dev`, nie mit dem `GITHUB_TOKEN`, sonst liefen die
Pflicht-Checks am Release-PR nicht. Als Repository-Secrets (Settings › Secrets and variables › Actions) braucht das
Cockpit-Repo:

| Secret | Inhalt |
| --- | --- |
| `JACOMEIT_DEV_CLIENT_ID` | Client-ID der App `jacomeit-dev` (beginnt mit `Iv`, nicht geheim) |
| `JACOMEIT_DEV_APP_PRIVATE_KEY` | der private Schlüssel der App, die ganze `.pem`-Datei |
| `COCKPIT_NACH_DEPLOY_TOKEN` | Header-Token für den Webhook „Nach Deploy“ von n8n „Cockpit-Befunde“ |

**Nach dem Release stößt `release.yaml` die Versions-Wache an:** Der letzte Schritt von `veroeffentlichen` ruft den
Webhook „Nach Deploy“ auf (`Authorization: Bearer` mit `COCKPIT_NACH_DEPLOY_TOKEN`). So steht „Verfügbar“ im Cockpit
sofort richtig und nicht erst um 06:20 am nächsten Morgen. Der Schritt läuft mit `continue-on-error`: Scheitert der
Aufruf, bleibt das Release grün, und die Zusammenfassung des Laufs nennt den Grund.

**Zuletzt hängt der Job `handbuch` das Handbuch als PDF an das Release,** je Zielgruppe eine Datei. Er druckt den Stand des
Release-Commits mit `npm run handbuch-pdf` und lädt erst hoch, wenn genau die vier PDFs dieser Version da sind
(`.github/scripts/handbuch-pdfs.sh`, geprüft in `test/handbuch-release.test.ts`). Das Release ist dann schon fertig: Scheitert der
Job, fehlen nur die PDFs.

- **Bei einer Störung** (Netz, Runner) starten Sie ihn über „Re-run failed jobs“ neu. „Re-run all jobs“ überspringt ihn, weil es den
  Tag dann schon gibt.
- **Bei einem Fehler im Inhalt**, etwa einer zu breiten Zeichnung, hilft kein Neustart: Der Job druckt immer den Commit des Releases.
  Beheben Sie ihn auf `main`; das nächste Release bringt die PDFs. Eilt es, drucken Sie lokal und laden sie von Hand hoch:
  `gh release upload v<version> handbuch-pdf/*.pdf`.

**Vor dem Release-PR** lokal `npm run handbuch-pdf` laufen lassen: Die CI prüft Verweise, Bilder und Zeichen, den Druck selbst nicht.

Versionen sind `X.Y.Z` ohne Zusatz: die erste Zahl für eine neue Hauptversion, die mittlere für neue
Funktionen und Migrationen, die letzte für Fehlerbehebungen. Vorabversionen veröffentlicht der Workflow nicht.

Das Image trägt genau ein Tag, die Version — kein `latest`, kein `X.Y`: Kundeninstanzen ziehen SemVer+Digest, nie
ein bewegliches Tag. Version und Commit werden ins Image gebacken
(`COCKPIT_VERSION`, `COCKPIT_COMMIT`). Den Digest aus dem Release trägt man **einmal** ein, als `COCKPIT_IMAGE_DIGEST` in die `.env` neben der Compose-Datei; beide
`image:`-Zeilen und die Selbstmeldung lesen ihn von dort. In Coolify steht er an allen Stellen der Compose-Datei
([ADR 0001](../../adr/0001-digest-aus-der-umgebung.md)).

Das Image gibt es für **amd64 und arm64**. Beide bauen nativ auf ihrem eigenen
Runner (`ubuntu-24.04-arm` für arm64) und werden nur per Digest gepusht. Erst danach fasst der Workflow sie zu
einem Manifest mit dem Versions-Tag zusammen. Der Digest im Release ist der dieses Manifests: eine einzige Angabe
für beide Architekturen, Docker wählt beim Ziehen die passende. Scheitert einer der Builds, entsteht weder Manifest
noch Tag.

Das Paket in GHCR ist **öffentlich**; Kundenserver ziehen es ohne Anmeldung. Der ganze Weg
auf einen Server steht unter [Das Cockpit auf eine Kundeninstanz bringen](../../installation.md); `docker/compose.fragment.yaml` und
`docker/Caddyfile.fragment` sind die einzige Wahrheit für Dienstblock und Routing.
