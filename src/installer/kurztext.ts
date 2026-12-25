/** Verbindungsadressen und Passwortangaben, wie sie in einer Meldung der Datenbank oder des Pakets stehen können. */
const ZUGANG = /postgres(?:ql)?:\/\/\S+|\bpassword\s*=\s*\S+/gi;

/** Eine Meldung, die aus einem Paket stammen kann, für Antrag, Prüfung, Stand und Log: eine Zeile, ohne Zugangsdaten, begrenzt. */
export function kurzText(meldung: string, hoechstens: number): string {
  // Die Meldung kann Megabytes lang sein: kürzen, bevor etwas sie zerlegt.
  const text = [...meldung.slice(0, 20 * hoechstens).replace(ZUGANG, '…').replace(/[\s\p{Cc}]+/gu, ' ').trim()];
  return text.length > hoechstens ? `${text.slice(0, hoechstens - 1).join('')}…` : text.join('') || 'unbekannter Fehler';
}
