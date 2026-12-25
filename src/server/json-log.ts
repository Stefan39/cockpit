/** Das Log der Prozesse ohne Fastify (Installer, Aufseher): eine JSON-Zeile je Ereignis, mit den Feldern und Stufen des Cockpits. */
type Schreiben = (felder: object, meldung: string) => void;

function zeile(level: number): Schreiben {
  return (felder, msg) => {
    process.stdout.write(`${JSON.stringify({ level, time: Date.now(), ...felder, msg })}\n`);
  };
}

export const jsonLog: { readonly info: Schreiben; readonly warn: Schreiben; readonly error: Schreiben } = { info: zeile(30), warn: zeile(40), error: zeile(50) };
