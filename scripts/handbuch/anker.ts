/** Anker der Überschriften nach den Regeln von GitHub; das PDF des Handbuchs und die Prüfung der Verweise rechnen damit gleich. */

/** Der Anker zum sichtbaren Text einer Überschrift, noch ohne Nummer bei Wiederholung. */
function ankerBasis(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

/** Vergibt die Anker einer Seite: Eine wiederholte Überschrift bekommt `-1`, `-2` … */
export function ankerVergeber(): (text: string) => string {
  const vergeben = new Set<string>();
  return (text) => {
    const basis = ankerBasis(text);
    let name = basis;
    for (let nummer = 1; vergeben.has(name); nummer += 1) {
      name = `${basis}-${nummer}`;
    }
    vergeben.add(name);
    return name;
  };
}
