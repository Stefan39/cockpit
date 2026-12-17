/**
 * Anordnen im Bearbeiten-Modus eines Dashboards (COPI-264) — der Browser-Teil, nur auf `GET /dashboard/:id/bearbeiten`.
 *
 * Ab `lg` (1024 px) wird das Raster `[data-raster]` ein Gridstack-Raster (`/gridstack.js` setzt `GridStack`, feste
 * Version aus `node_modules`): 12 Spalten, frei platzierbar ohne Nachrücken (`float`, wie die Anzeige), Ziehen am Kopf
 * (`.raster-kopf`), Größe nur an der rechten unteren Ecke, Mindestgröße aus `gs-min-w`/`gs-min-h`. Zeilen und Abstand
 * entsprechen der Anzeige: dort 4 rem Zeile plus 1 rem Abstand, hier eine Zelle von 5 rem mit 0,5 rem Rand je Seite —
 * so ist ein Widget im Editor genau so groß wie auf dem Dashboard.
 *
 * „Fertig" (`form[data-anordnung]`) schreibt vor dem Senden die ganze Anordnung als JSON `[{id,x,y,b,h}]` in das
 * versteckte Feld `anordnung` — aber nur, wenn mindestens ein Widget gegenüber dem Start von Gridstack verschoben oder in
 * der Größe geändert ist; ein klassisches POST, kein fetch. Ohne Skript, unter `lg` oder ohne Änderung bleibt das Feld leer, und
 * der Server ändert nichts (ein altes Dashboard wird so nicht ins Raster umgestellt). Den Hinweis zur Maus (`[data-raster-hinweis]`) zeigt das Skript nur, solange Gridstack läuft.
 * Unter `lg` startet Gridstack nicht; die Felder „Platz und Größe genau einstellen" bleiben
 * offen. Ab `lg` klappt das Skript sie ein und hält ihre Werte beim Ziehen aktuell. Wird das Fenster schmaler, schreibt es
 * die Anordnung vorher in das Feld `anordnung` und baut Gridstack ab: „Fertig" speichert die Mausänderungen dann trotzdem
 * (beim Submit ohne Gridstack bleibt der zuletzt gemerkte Wert stehen).
 *
 * Positionen setzt Gridstack per CSSOM (`element.style`), das erlaubt die CSP (`style-src 'self'`); im HTML steht kein
 * `style=`.
 */

export const AB_LG = '(min-width: 64rem)';

export const RASTER_OPTIONEN = Object.freeze({
  column: 12,
  cellHeight: '5rem',
  margin: '0.5rem',
  float: true,
  maxRow: 200,
  animate: false,
  handle: '.raster-kopf',
  resizable: { handles: 'se' },
});

/** Die Knoten von Gridstack als Anordnung, wie sie `POST /dashboard/:id/anordnung` erwartet. */
export function anordnungAus(knoten) {
  return knoten.map((eintrag) => ({ id: Number(eintrag.id), x: eintrag.x ?? 0, y: eintrag.y ?? 0, b: eintrag.w ?? 1, h: eintrag.h ?? 1 }));
}

/** Text und Felder einer Karte auf den Platz des Knotens bringen. */
function platzZeigen(element, knoten) {
  const { x = 0, y = 0, w = 1, h = 1 } = knoten;
  const text = element.querySelector('[data-raster-platz]');
  if (text) {
    text.textContent = `Spalte ${x + 1} · Zeile ${y + 1} · ${w} × ${h}`;
  }
  for (const [name, wert] of [
    ['spalte', x + 1],
    ['zeile', y + 1],
    ['breite', w],
    ['hoehe', h],
  ]) {
    const feld = element.querySelector(`[data-raster-feld="${name}"]`);
    if (feld) {
      feld.value = String(wert);
    }
  }
}

/** Verdrahtet die Seite (siehe Kopf); ohne Raster, Formular oder Gridstack tut es nichts. */
export function rasterVerdrahten(dokument, fenster, GridStack) {
  const behaelter = dokument.querySelector('[data-raster]');
  const formular = dokument.querySelector('form[data-anordnung]');
  const hinweis = dokument.querySelector('[data-raster-hinweis]');
  if (!behaelter || !formular || !GridStack) {
    return undefined;
  }
  const genau = (offen) => {
    for (const details of behaelter.querySelectorAll('details[data-raster-genau]')) {
      details.open = offen;
    }
  };
  let raster;
  let start = new Map();
  const schluessel = (eintrag) => `${eintrag.x ?? 0},${eintrag.y ?? 0},${eintrag.w ?? 1},${eintrag.h ?? 1}`;
  const geaendert = () => raster.engine.nodes.some((eintrag) => start.get(String(eintrag.id)) !== schluessel(eintrag));
  // Nur eine wirklich geänderte Anordnung wird gesendet; sonst bleibt das Feld leer (ein altes Dashboard wird nicht umgestellt).
  const merken = () => {
    const feld = formular.querySelector('input[name="anordnung"]');
    if (raster !== undefined && feld) {
      feld.value = geaendert() ? JSON.stringify(anordnungAus(raster.engine.nodes)) : '';
    }
  };
  const an = () => {
    behaelter.classList.replace('dashboard-gitter', 'grid-stack');
    genau(false);
    if (hinweis) {
      hinweis.hidden = false;
    }
    raster = GridStack.init(RASTER_OPTIONEN, behaelter);
    start = new Map(raster.engine.nodes.map((eintrag) => [String(eintrag.id), schluessel(eintrag)]));
    raster.on('change', (_ereignis, knoten) => {
      for (const eintrag of knoten ?? []) {
        if (eintrag.el) {
          platzZeigen(eintrag.el, eintrag);
        }
      }
    });
  };
  const aus = () => {
    merken();
    raster.destroy(false);
    raster = undefined;
    behaelter.classList.replace('grid-stack', 'dashboard-gitter');
    for (const element of [behaelter, ...behaelter.querySelectorAll('.grid-stack-item')]) {
      element.removeAttribute('style');
    }
    genau(true);
    if (hinweis) {
      hinweis.hidden = true;
    }
  };
  const breit = fenster.matchMedia(AB_LG);
  const anpassen = () => {
    if (breit.matches && raster === undefined) {
      an();
    } else if (!breit.matches && raster !== undefined) {
      aus();
    }
  };
  breit.addEventListener('change', anpassen);
  anpassen();
  formular.addEventListener('submit', merken);
  return { aktiv: () => raster !== undefined };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  rasterVerdrahten(document, window, window.GridStack);
}
