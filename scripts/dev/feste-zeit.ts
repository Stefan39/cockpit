/**
 * `VORSCHAU_JETZT` (COPI-259, Punkt 86): ein fester Zeitpunkt für die Vorschau, damit die Handbuch-Bilder nicht bei jedem
 * Lauf andere Uhrzeiten und „vor 3 Min." zeigen. Ohne Angabe gilt die echte Zeit; eine unlesbare Angabe bricht ab,
 * statt still die echte Zeit zu nehmen. Verlangt wird ein vollständiger ISO-Zeitpunkt mit Zeitzone.
 */
const ISO_MIT_ZEITZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export function festeZeit(wert: string | undefined): Date | undefined {
  if (wert === undefined || wert === '') {
    return undefined;
  }
  const zeit = new Date(wert);
  if (!ISO_MIT_ZEITZONE.test(wert) || Number.isNaN(zeit.getTime())) {
    throw new Error('VORSCHAU_JETZT muss ein ISO-Zeitpunkt mit Zeitzone sein, z. B. 2026-12-01T09:00:00Z.');
  }
  return zeit;
}
