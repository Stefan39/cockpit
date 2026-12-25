/** Die Exit-Codes des Server-Kommandos. */
export const EXIT_ERLEDIGT = 0;
export const EXIT_ABGELEHNT = 1;
export const EXIT_BEDIENUNG = 2;
/** Nur `kern-update start` und `fehlgeschlagen` (COPI-261): der Antrag steht in einem anderen Status. */
export const EXIT_ANDERER_STATUS = 3;
/** Nur `kern-update` (COPI-261): diesen Antrag gibt es nicht. */
export const EXIT_KEIN_ANTRAG = 4;
