/**
 * Die Dashboards (COPI-259, E1/E2) — der Browser-Teil, ohne Bibliothek.
 *
 * `widgetsLaden`: jeder Platzhalter `[data-widget-src]` holt sein Fragment einzeln (`GET /widget/…`) und bekommt es als
 * Inhalt. Die Abrufe laufen nebeneinander; ein langsamer oder kaputter blockiert die anderen nicht (Review Focus 4). Nach
 * dem Zeitlimit (Standard 10 s) oder bei einem Status außer 200 zeigt nur dieser Platzhalter den Fehlerzustand
 * (`data-widget-fehler`, neutraler Text). Eine 404 heißt „darf ich nicht (mehr) sehen": der Platzhalter verschwindet.
 * Das Fragment ist auf dem Server escaptes HTML aus einer festen Vorlage; das Skript baut nichts aus Inhalten zusammen.
 *
 * Ohne JavaScript bleibt je Platzhalter ein Link auf das Fragment (`<noscript>`). Das Anordnen im Bearbeiten-Modus macht
 * `dashboard-raster.js` (COPI-264).
 */

export const ZEITLIMIT_MS = 10_000;

const FEHLER_TEXT = 'Dieses Widget lässt sich gerade nicht laden.';

function fehlerZeigen(platzhalter) {
  platzhalter.setAttribute('data-widget-fehler', '');
  platzhalter.removeAttribute('aria-busy');
  const status = platzhalter.querySelector('[data-widget-status]');
  if (status) {
    status.textContent = FEHLER_TEXT;
  }
}

async function einesLaden(platzhalter, holen, zeitlimitMs) {
  const adresse = platzhalter.getAttribute('data-widget-src');
  const steuerung = typeof AbortController === 'undefined' ? undefined : new AbortController();
  let uhr;
  const ablauf = new Promise((_erfuellen, ablehnen) => {
    uhr = setTimeout(() => {
      steuerung?.abort();
      ablehnen(new Error('zeitlimit'));
    }, zeitlimitMs);
  });
  try {
    const antwort = await Promise.race([holen(adresse, { credentials: 'same-origin', headers: { accept: 'text/html' }, signal: steuerung?.signal }), ablauf]);
    if (antwort.status === 404) {
      platzhalter.remove();
      return;
    }
    // Eine abgelaufene Sitzung leitet auf die Anmeldeseite um: deren HTML gehört nicht in ein Widget (Punkt 50).
    if (antwort.status !== 200 || antwort.redirected) {
      throw new Error(`status ${antwort.status}`);
    }
    const html = await Promise.race([antwort.text(), ablauf]);
    platzhalter.innerHTML = html;
    platzhalter.removeAttribute('data-widget-src');
    platzhalter.removeAttribute('aria-busy');
  } catch {
    fehlerZeigen(platzhalter);
  } finally {
    clearTimeout(uhr);
  }
}

/** Füllt alle Platzhalter der Seite einzeln (siehe Kopf). */
export async function widgetsLaden(dokument, holen, zeitlimitMs = ZEITLIMIT_MS) {
  const platzhalter = [...dokument.querySelectorAll('[data-widget-src]')];
  await Promise.all(platzhalter.map((eintrag) => einesLaden(eintrag, holen, zeitlimitMs)));
}

if (typeof document !== 'undefined') {
  widgetsLaden(document, (adresse, optionen) => fetch(adresse, optionen)).catch(() => undefined);
}
