# Module hinzufügen und einrichten

[Zurück zum Handbuch](../README.md)

Ein Modul erweitert das Cockpit um ein Thema, zum Beispiel „Anfragen“ oder „Zeiterfassung“. Ihre Mitarbeiter sehen es als Bereich im
Menü. In der Verwaltung und in diesem Teil des Handbuchs heißt es überall „Modul“.

## Was unter „Module“ steht

Unter **Verwaltung → Module** sehen Sie alle installierten Module mit Version und Herkunft. Oben steht, ob Sie weitere hinzufügen
können:

| Anzeige | Bedeutung |
| --- | --- |
| „Der Installer ist verbunden.“ | Alles bereit. |
| „Der Installer meldet sich nicht. …“ | Das Hilfsprogramm auf dem Server läuft nicht. Sagen Sie Ihrem Betreuer Bescheid. |
| „Auf dieser Instanz ist der Installer nicht eingerichtet, …“ | Hinzufügen geht erst, wenn Ihr Betreuer den Installer einrichtet. |

![Die Seite Module: der Knopf „Modul hinzufügen“ und die Liste der installierten Module](../bilder/admin-module-desktop.png)

## Ein Modul hinzufügen

Sie brauchen die Internetadresse des Moduls und seine Version. Beides nennt Ihnen der Anbieter.

1. Bitten Sie Ihren Betreuer um eine frische **Sicherung** der Datenbank.
2. Öffnen Sie **Verwaltung → Module** und wählen Sie **Modul hinzufügen**.
3. Tragen Sie die **Adresse des Moduls** und die **Version** ein, etwa 1.2.0. Wählen Sie **Paket prüfen**.
4. Warten Sie, bis die Prüfung fertig ist. Die Seite lädt sich von selbst neu.
5. Lesen Sie, was das Modul darf. Worauf es ankommt, steht im nächsten Abschnitt.
6. Kommt das Modul aus einer fremden Quelle, setzen Sie den Haken, dass Sie ihr vertrauen.
7. Wählen Sie **Installation beantragen** oder **Freigeben und installieren**. Welcher Knopf dort steht, hängt von der
   [eingestellten Freigabe](updates.md#wer-ein-update-freigibt) ab.

Danach zeigt dieselbe Seite, wie weit es ist. Bringt das Modul eigenen Programmcode mit, startet das Cockpit dabei neu und ist für
einige Sekunden nicht erreichbar. Zeigt der Browser einen Fehler, laden Sie die Seite nach einer Minute neu.

| Stand des Antrags | Was das heißt |
| --- | --- |
| **wartet auf Freigabe** | Ein Agent fragt bei Ihnen nach. Kommt keine Rückfrage, sprechen Sie Ihren Betreuer an. Mit **Antrag zurückziehen** brechen Sie ab. |
| **freigegeben** oder **wird installiert** | Der Installer arbeitet. Sie müssen nichts tun. |
| **installiert** | Fertig. **Modul öffnen** führt dorthin. |
| **fehlgeschlagen** | Der Grund steht darunter. **Neu prüfen** beginnt von vorn. |

Danach fehlt oft noch etwas: [Einstellungen](#ein-modul-einrichten) und [Agenten](#agenten-anbinden). Soll Ihr Betreuer das Modul
sehen, geben Sie es ihm unter [Betreuung](betreuer-zugriff.md) frei.

## Vor dem Installieren: worauf Sie achten

![Die Seite „Modul prüfen“: Angaben zum Modul, seine Rechte und unten der Haken und der Knopf „Installation beantragen“](../bilder/admin-modul-pruefung-desktop.png)

- **Herkunft:** „eigene Quelle“ heißt, das Modul stammt vom Hersteller des Cockpits oder aus Ihrer privaten Modulquelle. Bei
  „fremde Quelle“ kommt es von jemand anderem. Name, Herausgeber und Lizenz hat das Cockpit dann nicht geprüft.
- **Rechte:** Hier steht, wer das Modul sieht („Sichtbar für“) und was es darf. Bei einem Update sind neue Rechte mit „neu“ markiert.
- **Eigener Code:** Steht dort, dass die Signatur gültig ist, kommt der Code unverändert vom Hersteller. Bei einer fremden Quelle
  kann der Code alles lesen, was das Cockpit lesen kann, auch Zugangsdaten. Installieren Sie so etwas nur, wenn Sie dem Anbieter
  wirklich vertrauen.

„Commit“, „Views“ und „Migrationen im Paket“ sind Angaben für die Technik. Wollen Sie sichergehen, bitten Sie Ihren Betreuer,
mit auf diese Seite zu sehen.

## Ein Modul einrichten

Steht in der Liste **Einstellungen fehlen**, braucht das Modul noch Angaben von Ihnen.

1. Wählen Sie beim Modul **Einrichten**.
2. Füllen Sie die Felder unter **Einstellungen** aus. Pflichtfelder sind mit „(Pflicht)“ gekennzeichnet.
3. Wählen Sie **Speichern**.

- **Geheime Werte,** etwa ein Schlüssel für einen anderen Dienst, zeigt das Cockpit nach dem Speichern nie wieder an. „Gesetzt.“
  heißt, dass einer hinterlegt ist. Lassen Sie das Feld leer, bleibt er bestehen. Mit **Gespeicherten Wert entfernen** löschen Sie ihn.
- **Erlaubte Domains:** Manche Module fragen, wohin ihre Links führen dürfen. Tragen Sie nur den Namen ein, etwa `example.com`,
  mehrere durch Komma getrennt.

Hat ein Modul keine Einstellungen, steht das dort. Dann ist nichts zu tun.

## Agenten anbinden

Manche Module bringen eigene Agenten mit. Sie laufen außerhalb des Cockpits und müssen einmal verbunden werden. Das übernimmt am
besten Ihr Betreuer oder wer Ihre Agenten betreibt. Was zu tun ist, steht unter **Einrichten** im Abschnitt **Agenten**:

1. **Vorlage herunterladen** und beim Agenten einspielen. Bei n8n danach an jedem Knoten den Zugang prüfen, denn beim Import wird oft
   ein falscher eingetragen.
2. **Token erzeugen** und sofort beim Agenten eintragen. **Das Cockpit zeigt es nur dieses eine Mal.** Geben Sie es nicht per E-Mail
   weiter: Wer es hat, kann auf dieses Modul zugreifen.
3. Den Agenten einmal laufen lassen und den Stand ansehen:

| Stand | Bedeutung |
| --- | --- |
| **Kein Token** | Der Agent kann sich noch nicht melden. |
| **Noch nicht gemeldet** | Es gibt ein Token, der Agent hat es aber noch nie benutzt. |
| **Verbunden, zuletzt …** | Der Agent hat sich in den letzten 24 Stunden gemeldet. |
| **Meldet sich nicht, zuletzt …** | Seit mehr als 24 Stunden kam nichts. Bei einem Agenten, der selten läuft, ist das in Ordnung. |

Soll Ihr Betreuer das Token selbst erzeugen, braucht er für das Modul die Freigabe [Lesen und entscheiden](betreuer-zugriff.md).
Über jedes neue Token bekommen die Betriebs-Admins eine E-Mail.

**Token verloren oder in falsche Hände geraten?** Wählen Sie **Weiteres Token erzeugen**, tragen Sie das neue beim Agenten ein und
wählen Sie beim alten **Widerrufen**. Das gilt sofort und lässt sich nicht zurücknehmen.

## Gekaufte und gemietete Module

Kommt ein Modul aus Ihrer privaten Modulquelle, steht in der Liste eine Zeile **Lizenz**:

| Anzeige | Was das für Sie heißt |
| --- | --- |
| „Gekauft.“ | Das Modul läuft ohne Ende. |
| „Gemietet.“ | Die Miete läuft. |
| „Miete endet am …“ | Bis zu diesem Tag ist bezahlt. |
| „Miete endete am … Ab dem … ruht das Modul.“ | Sie haben noch bis zu 14 Tage, um zu verlängern. |
| „Die Lizenz konnte seit dem … nicht geprüft werden. …“ | Sagen Sie Ihrem Betreuer Bescheid. |

**Wenn ein Modul ruht,** bleiben Ihre Daten erhalten und lesbar, nur neue Aktionen und Updates gehen nicht. Gekaufte Module ruhen
nie. Haben Sie verlängert, wählen Sie im Abschnitt **Lizenz** **Jetzt prüfen**. Danach läuft das Modul wieder.

## Wenn etwas nicht klappt

**„Module mit Code: nicht eingerichtet“**
Das stört nur, wenn Sie ein Modul mit eigenem Code installieren wollen. Dann muss Ihr Betreuer den Server darauf vorbereiten.

**„Code nicht geladen: …“**
Die eigenen Seiten des Moduls fehlen im Menü, seine Daten bleiben erhalten. Lassen Sie das Modul noch einmal prüfen und installieren.
Hilft das nicht, schicken Sie Ihrem Betreuer den Text.

**„Code abgeschaltet“**
Entweder hat Ihr Betreuer das getan, oder das Cockpit hat sich nach mehreren Abstürzen selbst geschützt. Der Satz darunter sagt,
was zutrifft und was zu tun ist.

**„Das Manifest dieses Moduls ist ungültig.“**
Das Cockpit kann die Beschreibung des Moduls nicht lesen. Fügen Sie das Modul in der neuesten Version noch einmal hinzu.

**„Für dieses Modul ist schon eine Installation oder ein Update offen.“**
Warten Sie, bis der laufende Antrag fertig ist, oder ziehen Sie ihn zurück.

**„Bitte neu anmelden“**
Zum Installieren darf Ihre Anmeldung höchstens 15 Minuten alt sein. Wählen Sie **Abmelden und neu anmelden** und
lassen Sie das Paket danach noch einmal prüfen.

**„Es wurde nichts gespeichert. Bitte prüfen Sie die markierten Felder.“**
Unter jedem markierten Feld steht, was nicht passt.

**„Die Einstellungen wurden inzwischen geändert, es wurde nichts gespeichert. …“**
Jemand war schneller. Prüfen Sie die Werte und speichern Sie noch einmal.

**Sie möchten ein Modul entfernen.**
In der Verwaltung geht das nicht. Sprechen Sie Ihren Betreuer an.
