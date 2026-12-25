/** Zwei Zeiten, die zusammenpassen müssen: die des Aufsehers (`server/aufseher.ts`) und die des Installers (`installer/code-ablage.ts`). */

/** So lange darf das Cockpit schweigen; danach gilt es dem Aufseher als hängend. */
export const STILLE_MS = 30_000;

/**
 * So lange nach dem Umschalten darf das Cockpit nicht noch einmal starten. Länger als `STILLE_MS`: Einen Hänger bemerkt der Aufseher erst
 * dann, eine Endlosschleife endet erst nach weiteren 10 Sekunden mit `SIGKILL`, und der Installer sieht beides erst am nächsten Start.
 * Gemessen liegen zwischen Lauschen und zweiter Meldung gut 43 Sekunden; was später als wenige Sekunden nach dem Lauschen hängt, bleibt
 * unbemerkt.
 */
export const BEOBACHTEN_MS = STILLE_MS + 15_000;
