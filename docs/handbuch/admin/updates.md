# Updates

[Zurück zum Handbuch](../README.md)

Updates bringen Verbesserungen und schließen Sicherheitslücken. Um das Cockpit selbst kümmert sich Ihr Betreuer. Um Module aus
Paketen können Sie sich selbst kümmern.

## Ist alles aktuell?

Öffnen Sie **Verwaltung → Updates**. Im Reiter **System** steht unter „Cockpit“ einer dieser Sätze:

| Anzeige | Bedeutung |
| --- | --- |
| „Aktuell.“ | Es läuft kein Update, und das letzte ist nicht gescheitert. |
| „Update angefragt.“ | Ein Update ist beantragt oder läuft gerade. |
| „Update fehlgeschlagen, Betreuer ist informiert.“ | Sie müssen nichts tun. |

Ob es eine neue Version des Cockpits gibt, sieht nur der Betreuer.

## Was während eines Updates zu sehen ist

Bei einem Update startet das Cockpit neu. **Es ist dann kurz nicht erreichbar. Das ist normal.** Der Browser zeigt in dieser Zeit
einen Fehler oder eine leere Seite.

1. Warten Sie etwa eine Minute und laden Sie die Seite neu.
2. Was Sie gerade in ein Formular getippt und noch nicht abgeschickt hatten, geben Sie noch einmal ein. Alles Gespeicherte ist da.
3. Ist das Cockpit nach einer Viertelstunde noch nicht zurück, rufen Sie Ihren Betreuer an.

## Ein Modul aktualisieren

Der Installer sucht alle 6 Stunden nach neuen Versionen. Gibt es eine, zeigen das ein Punkt an **Verwaltung** und der Eintrag
„Modul-Update verfügbar“ im Posteingang oben rechts.

![Der Reiter Module: die installierte und die neueste Version der Zeiterfassung mit dem Knopf „Update prüfen“](../bilder/admin-updates-module-desktop.png)

1. Bitten Sie Ihren Betreuer um eine frische **Sicherung** der Datenbank.
2. Öffnen Sie **Verwaltung → Updates** und den Reiter **Module**.
3. Wählen Sie beim Modul **Update prüfen**.
4. Weiter geht es wie beim [Hinzufügen eines Moduls](module.md#ein-modul-hinzufügen): Angaben lesen, dann beantragen. Neue Rechte sind
   mit „neu“ markiert.

Steht dort **Neue Hauptversion**, kann sich Gewohntes ändern. Wählen Sie dafür eine ruhige Zeit und sagen Sie Ihren Mitarbeitern
Bescheid.

Mit **Jetzt prüfen** sucht der Installer sofort nach neuen Versionen. Module, die Ihr Betreuer von Hand eingespielt hat, stehen hier
nicht. Um deren Updates kümmert er sich.

## Wer ein Update freigibt

Bevor ein Update installiert wird, muss es jemand freigeben. Wie das geht, stellt Ihr Betreuer ein, für das Cockpit und für die Module
getrennt. Sprechen Sie mit ihm ab, was zu Ihrem Betrieb passt.

| Einstellung | Beim Cockpit | Bei Modulen aus Paketen |
| --- | --- | --- |
| **Mit Rückfrage** (am Anfang eingestellt) | Der Betreuer stellt einen Antrag. Installiert wird erst nach einer gesonderten Zustimmung. | Sie stellen den Antrag. Danach fragt ein Agent bei Ihnen nach. |
| **Direkt installieren** | Mit der Bestätigung des Betreuers geht es los. | Mit Ihrer Bestätigung geht es los. |
| **Automatisch installieren** | Neue Versionen kommen von selbst, in einem festen Zeitfenster. Üblich ist Dienstag von 7 bis 9 Uhr. | Gilt hier nicht. Es bleibt bei der Rückfrage. |

Eine neue Hauptversion des Cockpits kommt nie automatisch. Und ist ein automatisches Update gescheitert, versucht das Cockpit
dieselbe Version nicht noch einmal von selbst.

## Wenn etwas nicht klappt

**Der Antrag für ein Modul bleibt auf „wartet auf Freigabe“.**
Wahrscheinlich gibt es bei Ihnen keinen Agenten, der nachfragt. Bitten Sie Ihren Betreuer, die Freigabe für Module auf **Direkt
installieren** zu stellen. Ziehen Sie den Antrag danach zurück und lassen Sie das Paket neu prüfen, denn für ihn gilt noch die alte
Einstellung.

**„Der Installer meldet sich nicht …“** oder **„… mit einer anderen Version als das Cockpit gemeldet. …“**
Sagen Sie Ihrem Betreuer Bescheid. Das Cockpit selbst arbeitet weiter.

**Der Knopf „Update prüfen“ fehlt.**
Der Grund steht an der Karte, zum Beispiel weil für das Modul noch ein Antrag offen ist.

**Ein Update für ein Modul ist fehlgeschlagen.**
Den Grund sehen Sie unter **Verwaltung → Module** im Abschnitt **Anträge**. Die bisherige Version gilt weiter. Schicken Sie den Text
Ihrem Betreuer.
