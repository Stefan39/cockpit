# Updates für Betreuer

[Zurück zum Handbuch](../README.md)

Unter **Verwaltung → Updates** beantragen Sie Updates des Cockpits und der Module ohne Paket und stellen ein, wie Updates freigegeben
werden. Was der Betriebs-Admin dort sieht, steht unter [Updates](../admin/updates.md) im Handbuch für Administratoren.

Modul-Pakete aus eigener Quelle können auch Sie unter **Verwaltung → Module** installieren. Bei einer fremden Quelle darf das nur ein
Betriebs-Admin ([Module hinzufügen](../admin/module.md#ein-modul-hinzufügen)).

## Was nur Sie sehen

- **Reiter System:** Version, laufender Digest, Soll-Digest, verfügbare Version, Stand der Versions-Wache und der letzte Antrag. Der
  Betriebs-Admin liest hier nur einen Satz.
- **Reiter Module:** zusätzlich die Module ohne Paket mit Herkunft und Antrag.
- **Reiter Agenten:** gemeldete Agenten mit Version und die Agenten der Module mit ihrer letzten Meldung.

## Ein Update des Cockpits beantragen

1. Meldet die Versions-Wache ein Update, steht an der Karte „Cockpit“ der Knopf **Update installieren**.
2. Prüfen Sie auf der Bestätigungsseite, was läuft und was kommt.
3. Bestätigen Sie. Je nach Freigabemodus heißt der Knopf **Antrag stellen** oder **Freigeben und installieren**.

Solange der Antrag auf die Freigabe wartet, können Sie ihn zurückziehen. Einen bestimmten Stand, etwa für den Weg zurück, geben Sie
unter **Bestimmten Stand wählen** ein. Er wird immer außerhalb des Cockpits freigegeben.

## Den Freigabemodus einstellen

Im Abschnitt **Freigabe von Updates** wählen Sie, für das Cockpit im Reiter System, für die Module im Reiter Module:

| Modus | Was gilt |
| --- | --- |
| **Mit Rückfrage** | Freigegeben wird außerhalb des Cockpits, auf dem Weg, der für die Instanz eingerichtet ist. |
| **Direkt installieren** | Die Bestätigung im Cockpit ist die Freigabe. |
| **Automatisch installieren** | Das Cockpit stellt den Antrag selbst, für sich nur im Wartungsfenster und nie bei einer neuen Hauptversion. |

Bei Modulen aus Paketen zählt „Automatisch installieren“ wie die Rückfrage. Ohne einen Agenten, der Modul-Installationen abholt und
nachfragt, bleiben solche Anträge liegen. Stellen Sie dann auf **Direkt installieren**. Schon gestellte Anträge behalten ihren Modus.

Prüfungen, Digests, Anträge und Abläufe im Einzelnen: [Updates: Umsetzung](../entwickler/technik/updates.md).
