# Weitere Betreuer-Personen

[Zurück zum Handbuch](../README.md)

Eine Instanz hat genau einen **Hauptbetreuer**. Er kann weitere Personen einladen, die mit ihm betreuen, zum Beispiel eine Vertretung im Urlaub. Eine weitere Person hat dieselben Rechte wie der Hauptbetreuer, mit einer Ausnahme: Einladen und Wechseln der Betreuung bleibt dem Hauptbetreuer. Wie bei jedem Betreuer sieht sie Fachdaten eines Moduls nur nach Freigabe durch den Betriebs-Admin ([Betreuer-Zugriff](../admin/betreuer-zugriff.md)).

## Die Seite Betreuer-Personen

![Verwaltung › System › Betreuer-Personen](../bilder/verwaltung-betreuer-personen-desktop.png)

**Verwaltung → System → Betreuer-Personen** (`/verwaltung/system/betreuung`) zeigt alle Betreuer-Personen mit Rolle, Zugang und Stand:

| Stand | Bedeutung |
| --- | --- |
| aktiv | Die Person hat Zugang (kein Ablauf oder der Ablauf liegt in der Zukunft, nicht gesperrt). |
| abgelaufen | Das Datum „Zugang bis“ ist vorbei. |
| gesperrt | Der Hauptbetreuer oder der Betriebs-Admin hat die Person gesperrt. |

Jede Betreuer-Person sieht die Liste und darunter die **Offenen Einladungen** in die Betreuung. Das Formular **Weitere Person einladen**, den Knopf **Sperren** bei einer weiteren Person und den Knopf **Zurückziehen** bei einer Einladung gibt es nur für den Hauptbetreuer. Eine zurückgezogene Einladung gilt sofort nicht mehr; das Cockpit fragt dabei nicht nach.

## Eine Person einladen

1. Unter **Weitere Person einladen** die E-Mail-Adresse eintragen und, wenn der Zugang enden soll, das Datum „Zugang bis“. Am genannten Tag gilt der Zugang noch den ganzen Tag (bis Mitternacht in der Zeit des Betriebs). Ohne Datum ist er unbefristet.
2. Liegt Ihre Anmeldung länger als 15 Minuten zurück, [bestätigen Sie zuerst, dass Sie es sind](sicherheit.md#bestätigung-bei-heiklen-aktionen). Danach geht die Einladung mit Ihren Eingaben hinaus.
3. Die Person bekommt eine Mail mit dem Link; er gilt 3 Stunden und lässt sich einmal einlösen. Sie legt Passwort und zweiten Faktor selbst fest. Ohne zweiten Faktor hat sie keine Rechte.
4. Beim Einlösen bekommen **alle Betriebs-Admins** die Sicherheitsmail „Neue Person in der Betreuung“ (ohne Link, ohne Adresse). Ohne eingerichteten Mailversand entfällt sie.

Die Rolle Betreuer lässt sich nur hier vergeben, nie über das allgemeine Einladungsformular.

## Ablauf und Sperre

- **Ablauf:** Es gibt keinen Takt, der Konten abräumt. Die Prüfung geschieht bei jeder Anfrage: Ist der Ablauf erreicht, hat die Person mit der nächsten Anfrage keinen Zugang mehr, auch mit offener Sitzung. Die Sitzung bleibt bestehen, sie öffnet nur nichts mehr. Dasselbe gilt für den Update-Planer: Hat eine solche Person den Freigabemodus auf „automatisch“ gestellt, stellt der Planer nach Ablauf oder Sperre keine Anträge mehr in ihrem Namen.
- **Sperre:** Der Hauptbetreuer sperrt eine weitere Person hier auf der Seite Betreuer-Personen (`POST /verwaltung/system/betreuung/personen/:id/sperren`), auch solange es noch keinen Betriebs-Admin gibt. Der Betriebs-Admin sperrt sie unter **Verwaltung → Betrieb und Daten → Betreuung** im Abschnitt „Personen der Betreuung“ (Recht `betreuer_zugriff_freigeben`; auf der Betreiber-Instanz der Hauptbetreuer, eine weitere Person dort nicht). Die Sperre gilt dauerhaft und wird nicht zurückgenommen; eine neue Einladung legt ein neues Konto an und geht deshalb an eine andere E-Mail-Adresse. Vor dem Sperren fragt das Cockpit nach. Der Hauptbetreuer lässt sich nicht sperren. Alle Betriebs-Admins bekommen die Sicherheitsmail „Betreuer-Person gesperrt“; eine laufende Admin-Vertretung der Person endet, mit der Mail an beide Seiten.
- **Offene Einladungen:** Eine Einladung, die eine Betreuer-Person verschickt hat (weitere Betreuer-Person, Betriebs-Admin oder, aus der Vertretung, Mitarbeiter), lässt sich nur einlösen, solange diese Person noch gültig zur Betreuung gehört. Eine Einladung als weitere Betreuer-Person verlangt zusätzlich, dass der Absender noch Hauptbetreuer ist. Nach Sperre, Ablauf oder Übergabe zeigt das Einlösen „Diese Einladung gilt nicht mehr“ und legt nichts an; das gilt auch, wenn der bisherige Hauptbetreuer nach der Übergabe als weitere Betreuer-Person bleibt.
- Beides steht im Protokoll: `betreuer_eingeladen` (mit dem Ablauf als Zahl `bis`, Sekunden seit 1970) und `betreuer_gesperrt`.

## Hauptbetreuer wechseln

Der Hauptbetreuer wechselt nur am Server ([`betreuer-uebergeben`](befehle.md)). Das Ziel wird Hauptbetreuer, auch eine weitere Person (sie verliert dabei ihren Ablauf; eine gesperrte Person nimmt der Befehl nicht). Der bisherige Hauptbetreuer wird Mitarbeiter, Betriebs-Admin oder mit `--bisheriger-wird weitere` selbst eine weitere Person ohne Ablauf. Weitere Betreuer, die nicht beteiligt sind, bleiben unberührt. Endet dabei eine Admin-Vertretung, bekommen die Person und alle Betriebs-Admins die Sicherheitsmail wie bei einem Ende durch den Betriebs-Admin (mit eingerichtetem `SMTP_*` am Server).

## Technik

- Migration `0066`: `user.betreuer_art` (`haupt`/`weitere`; die Art wird aus der Rolle abgeleitet, ein Betreuer ohne Angabe ist der Hauptbetreuer), Index `user_hoechstens_ein_hauptbetreuer`, Tabelle `cockpit.betreuer_person` (Ablauf, Sperre, nie gelöscht) und `einladung.gueltig_bis`.
- Die Regel „gilt dieser Betreuer?“ steht einmal in `src/auth/betreuer-gueltig.ts` und wird beim Lesen des Zugangs (`zugangsZustandLesen`, eine Abfrage) und im Update-Planer angewandt.
- Der Schutz „ein aktivierter Betreuer bleibt bestehen“ gilt weiter für den Hauptbetreuer; eine weitere Person darf herabgestuft werden.
- Die Rücknahme von `0066` (`migrieren --zurueck`) befördert niemanden: weitere Betreuer werden Mitarbeiter und als gelöscht markiert, ihre Sitzungen enden.
