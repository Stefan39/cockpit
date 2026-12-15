/**
 * Typen für `dashboard.js` (COPI-259), damit die Tests das Browser-Skript typgeprüft einbinden. Das Skript selbst ist
 * reines JavaScript ohne Build-Schritt und wird unverändert ausgeliefert.
 */
/** Das Zeitlimit je Widget im Client (Review Focus 4): 10 s. */
export const ZEITLIMIT_MS: number;

/** Das Dokument, soweit die Funktionen es brauchen (ohne DOM-Typen: die Tests laufen ohne Browser). */
export interface DashboardDokument {
  querySelectorAll(auswahl: string): Iterable<unknown>;
}

/** Platzhalter `[data-widget-src]` einzeln füllen; Fehlerzustand bei Zeitlimit oder Status ≠ 200, bei 404 weg. */
export function widgetsLaden(dokument: DashboardDokument, holen: typeof fetch, zeitlimitMs?: number): Promise<void>;

/** Nur im Bearbeiten-Modus: Drag&Drop sendet das Formular „verschieben" mit `nach` = Zielposition. */
export function ziehenVerdrahten(dokument: DashboardDokument): void;
