/** Zwei Zeiten, die zusammenpassen müssen: die des Aufsehers (`server/aufseher.ts`) und die des Installers (`installer/code-ablage.ts`). */

/** So lange darf das Cockpit schweigen; danach gilt es dem Aufseher als hängend. */
export const STILLE_MS = 30_000;

/**
 * So lange nach dem Umschalten darf das Cockpit nicht noch einmal starten. Länger als `STILLE_MS`: Einen Hänger bemerkt der Aufseher erst
 * dann, beendet ihn sofort, und der Installer sieht ihn erst am nächsten Start. Zwischen dem Beginn des Hängers und der zweiten Meldung
 * liegen so rund 33 Sekunden; was später als etwa 10 Sekunden nach dem Lauschen hängt, bleibt unbemerkt.
 */
export const BEOBACHTEN_MS = STILLE_MS + 15_000;
