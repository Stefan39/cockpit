# Rollen und Rechte

[Zurück zum Handbuch](../README.md)

Die Rolle legt fest, was jemand im Cockpit sieht und tun darf. Zwei Rollen gibt es fertig, weitere stellen Sie selbst zusammen.

## Die festen Rollen

Jedes Konto hat genau eine davon. Sie wird mit der [Einladung](einladungen.md) festgelegt und lässt sich danach nicht mehr ändern.

| Rolle | Was sie darf |
| --- | --- |
| **Mitarbeiter** | mit den Modulen arbeiten, die für Mitarbeiter gedacht sind, und den Chat nutzen |
| **Betriebs-Admin** | dazu alles, was in diesem Handbuch steht |

Der **Betreuer** hat eine eigene Rolle. Die können Sie nicht vergeben. Weitere Personen der Betreuung lädt nur der Hauptbetreuer ein.

## Eine eigene Rolle anlegen

Mit einer eigenen Rolle darf ein Mitarbeiter mehr als sonst. Die Büroleitung kann so zum Beispiel ein bestimmtes Modul sehen, ohne
gleich alles verwalten zu dürfen.

![Die Seite Rollen: oben die eigenen Rollen, darunter „Ansicht als Rolle“ mit den Knöpfen „Ansehen als“](../bilder/verwaltung-rollen-desktop.png)

1. Öffnen Sie **Verwaltung → Rollen** und wählen Sie **Neue Rolle**.
2. Geben Sie einen **Namen** ein, höchstens 40 Zeichen.
3. Kreuzen Sie unter **Rechte** an, was die Rolle allgemein darf.
4. Kreuzen Sie je Modul **Modul sehen** und die gewünschten Modulrechte an. Welche Rechte es gibt, bestimmt das Modul.
5. Wählen Sie **Speichern**.
6. Vergeben Sie die Rolle unter **Verwaltung → Benutzer** am [Konto der Person](benutzer.md#eine-eigene-rolle-vergeben).

Eine Person kann mehrere eigene Rollen haben. Sie ergänzen ihre feste Rolle und nehmen ihr nichts weg. Ändern Sie eine Rolle, gilt
das sofort für alle, die sie haben.

**Diese Rechte bringen einem Mitarbeiter etwas:**

| Recht | Was es erlaubt |
| --- | --- |
| **Benutzer sehen** | die Seite „Benutzer“ ansehen |
| **Erscheinungsbild, Navigation und Dashboards ändern** | diese Seiten und die Kanäle in der Verwaltung. Dazu erscheinen **Module** (nur die Liste) und **Updates** (nur, ob alles aktuell ist). |
| **Eigene Rollen verwalten** | eigene Rollen anlegen und ändern, aber nur mit Rechten, die die Person selbst hat |
| **Modul sehen** und die Modulrechte | mit dem Modul arbeiten, auch wenn es sonst nicht für Mitarbeiter gedacht ist |

„Chat nutzen“ hat jeder Mitarbeiter ohnehin. „Mitarbeiter einladen“ und „Benutzer bearbeiten“ kreuzen Sie besser
nicht an: Beides kann nur ein Betriebs-Admin. Beim Mitarbeiter erscheint sonst womöglich ein Eintrag **Einladen**, der nicht
funktioniert. Auch die Freigabe für den Betreuer bleibt den Betriebs-Admins vorbehalten.

Module installieren können Sie ebenfalls nicht über eine eigene Rolle vergeben. Das dürfen nur Betriebs-Admins und der Betreuer, der
Betreuer aber nur bei Modulen aus [eigener Quelle](module.md#vor-dem-installieren-worauf-sie-achten).

## Das Cockpit mit den Augen anderer sehen

So prüfen Sie, was eine Rolle wirklich sieht:

1. Wählen Sie auf der Seite **Rollen** bei der gewünschten Rolle **Ansehen als**.
2. Klicken Sie sich durch das Cockpit. Oben auf jeder Seite steht, als wen Sie es gerade sehen.
3. Wählen Sie dort **Beenden**.

![Die Startseite in der Ansicht als Mitarbeiter, oben das Band mit dem Knopf „Beenden“](../bilder/admin-vorschau-desktop.png)

Ändern können Sie in dieser Ansicht nichts, auch nicht mit **Dark Mode** oder **Wie System** links unten. Nach spätestens einer
Stunde endet sie von selbst.

## Eine eigene Rolle löschen

Wählen Sie bei der Rolle **Bearbeiten** und dann **Rolle löschen**. Das Cockpit fragt nicht nach. Alle, die diese Rolle hatten,
verlieren die Rechte daraus sofort.

## Wenn etwas nicht klappt

**„Bitte einen Namen mit 1 bis 40 Zeichen angeben.“**
Der Name fehlt oder ist zu lang. Es wurde nichts gespeichert.

**„Die Rolle enthält ein Recht, das Sie selbst nicht haben …“**
Sie können nur vergeben, was Sie selbst dürfen. Bitten Sie einen Betriebs-Admin, die Rolle zu ändern.

**Jemand sieht ein Modul trotz eigener Rolle nicht.**
Prüfen Sie, ob in der Rolle **Modul sehen** angekreuzt ist und ob die Rolle am Konto wirklich vergeben ist.

**Statt einer Seite erscheint nur `{"fehler":"vorschau"}`.**
Sie sehen das Cockpit gerade als andere Rolle, und dabei lässt sich nichts ändern. Gehen Sie im Browser zurück und wählen Sie oben
**Beenden**.
