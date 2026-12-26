/**
 * Die installierbare App (COPI-58) — der Browser-Teil, auf jeder angemeldeten Seite.
 *
 * 1. Meldet den Service Worker an (`/sw.js`, Geltungsbereich `/`). Er speichert nichts; er macht das Cockpit
 *    installierbar und nimmt später Push an (COPI-59).
 * 2. Zeigt in den Einstellungen, ob Benachrichtigungen auf diesem Gerät gehen (ADR 6: „das Cockpit muss fehlenden
 *    Push-Zugang erkennen und anzeigen"). Die Texte stehen im HTML (`[data-push-zustand]`, verborgen); das Skript
 *    macht nur den passenden sichtbar. Ohne Skript bleibt der Hinweis stehen, dass es dafür JavaScript braucht.
 *
 * iPhone und iPad: Web Push erst ab iOS 16.4 und **nur** nach „Zum Home-Bildschirm" — im Safari-Tab gibt es keine
 * Push-Berechtigung. Ein iPad meldet sich als Mac; es verrät sich über den Touchscreen.
 *
 * 3. Schaltet Push für dieses Gerät an und aus (COPI-59): der öffentliche VAPID-Schlüssel steht an der Steuerung
 *    (`data-push-schluessel`); das Abo geht als JSON an `/push/abo`, das Abmelden an `/push/abmelden`.
 *
 * 4. Lädt Seiten mit `data-aktualisieren="<Sekunden>"` neu, sobald ihr Stand älter ist (COPI-105): in der installierten
 *    App gibt es keine Neuladen-Geste, man sähe sonst unbemerkt einen alten Stand. Geprüft wird alle 15 Sekunden und
 *    sofort beim Zurückkehren in die App. Nie, solange die Seite verborgen ist, das Gerät offline ist (sonst stünde eine
 *    Fehlerseite statt des alten Stands da) oder ein Formular bearbeitet wird. Vor dem Neuladen fragt das Skript
 *    `/gesund` ab: antwortet der Server nicht oder nicht mit Erfolg (Neustart beim Update, Proxy mit 502), bleibt der alte
 *    Stand. Gelingt die Abfrage, lädt die Seite normal neu, auch wenn sie dann 404, 403 oder die Anmeldung zeigt.
 *    Dasselbe gilt für Seiten, die auf den Installer warten (`<meta name="neu-laden" content="<Sekunden>; url=<Ziel>">`,
 *    COPI-261): Sie fragen nach, bis `/gesund` wieder antwortet, mit wachsendem Abstand, und laden dann ihr Ziel. Ohne Skript gilt
 *    stattdessen der Meta-Weg im `noscript`.
 *
 * 5. Der Posteingang im Kopf (COPI-112): blendet die Filter ein (Alle, Chat, Mails, Meldungen), schließt das Panel mit
 *    Escape (nur sie, nicht zugleich die Schublade), einem Klick daneben oder dem Schließen-Knopf, lädt die gelesenen
 *    Einträge erst beim ersten Öffnen nach (`GET /posteingang?gelesene=1`) und holt den Posteingang jede Minute neu (`GET /posteingang`,
 *    ein fertig escaptes HTML-Stück vom Server) — nur, solange er zugeklappt und die Seite sichtbar ist. Eine Seite mit
 *    offenem Posteingang lädt sich nicht von selbst neu (4.).
 *
 * 6. Push bei neuen Einträgen (COPI-116): die Zahl am App-Symbol folgt dem Badge (`data-posteingang-gesamt`), beim
 *    Laden und bei jedem Nachholen; die Adresse `/#posteingang` (Ziel des Push) klappt den Posteingang auf.
 *
 * 7. „Text kopieren" (COPI-91): Knöpfe mit `data-kopieren="<id>"` sind ohne Skript verborgen (`hidden`); gibt es die
 *    Zwischenablage, werden sie sichtbar und legen den Text des Elements mit dieser `id` hinein. Ohne Skript bleibt der
 *    Text markierbar.
 *
 * 8. Aufklappbare Bereiche der Übersicht (COPI-122) und Gruppen der Navigation (COPI-259): `<details data-merken="<schluessel>">`
 *    merkt sich auf/zu in diesem Browser (`localStorage`, `cockpit-bereich:<schluessel>`). Ein Bereich mit offenen Punkten
 *    trägt das Attribut nicht und bleibt immer offen; eine Gruppe mit der aktuellen Seite (`aria-current`) ebenso. Ohne Speicher (privates Fenster, gesperrt) bleibt es beim Stand des Servers.
 *
 * 9. Die Schublade der Seitennavigation (COPI-259): unter `lg` liegt die Navigation links neben der Seite und ist zu. Der
 *    Menüknopf (`data-schublade-oeffnen`) öffnet sie (`aria-expanded`, Klasse `schublade-offen` am `body`); Esc, ein Klick
 *    auf den Hintergrund oder den Schließen-Knopf (`data-schublade-schliessen`) schließen sie, und der Fokus kehrt zum
 *    Menüknopf zurück; ohne Skript öffnet der Link `#schublade` sie per CSS `:target`, ein Wechsel über `lg` schließt sie. Steht `#schublade` beim Laden in der Adresse, startet sie offen; jedes Schließen entfernt den Anker. Am Desktop ist die Navigation immer da, der Knopf ausgeblendet.
 *
 * `pushZugang`, `istIos`, `schluesselBytes`, `neuLadenFaellig`, `neuLadenLesen`, `neuLadenPause`, `erreichbar`, `wartenUndLaden`, `aktualisierenVersuchen`, `formularBeschaeftigt`, `symbolZahl`, `bereichOffen` und `schubladeVerdrahten` stehen einzeln bereit, damit
 * `test/pwa-skript.test.ts` sie ohne Browser prüfen kann.
 */

/** Kürzester Takt, den das Skript annimmt: ein Tippfehler im Markup soll keine Neulade-Schleife auslösen. */
const TAKT_MINDESTENS = 15;
const PRUEFEN_ALLE_MS = 15_000;

/** Ob die Seite jetzt neu geladen werden soll. */
export function neuLadenFaellig({ jetzt, geladenUm, taktSekunden, sichtbar, online, beschaeftigt }) {
  if (!Number.isFinite(taktSekunden) || taktSekunden < TAKT_MINDESTENS) {
    return false;
  }
  return sichtbar && online && !beschaeftigt && jetzt - geladenUm >= taktSekunden * 1000;
}

/** Nach Fehlversuchen nie seltener als so (außer der Takt der Seite ist noch länger). */
const PAUSE_HOECHSTENS = 30;
/** Eine hängende Anfrage zählt nach dieser Zeit als Fehlversuch. */
const ANFRAGE_HOECHSTENS_MS = 20_000;
const GESUND_ADRESSE = '/gesund';

/**
 * Läuft das Cockpit gerade? Gefragt wird `/gesund` (ohne Sitzung, schreibt nichts), nicht die Seite selbst: sie würde sonst
 * zweimal gerechnet, setzte womöglich Gelesen-Markierungen und bliebe bei entzogenem Recht für immer stehen. Netzfehler,
 * 5xx und die 404 eines Proxys ohne Ziel zählen nicht.
 */
export async function erreichbar(holen) {
  try {
    const antwort = await holen(GESUND_ADRESSE, { cache: 'no-store', signal: globalThis.AbortSignal.timeout(ANFRAGE_HOECHSTENS_MS) });
    return antwort.ok;
  } catch {
    return false;
  }
}

/** Die Angabe `"<Sekunden>; url=<Ziel>"` (Ziel wahlweise, sonst die eigene Adresse); `undefined` bei allem anderen. */
export function neuLadenLesen(inhalt, adresse) {
  const treffer = /^([1-9][0-9]{0,3})(?:; url=(.+))?$/.exec(inhalt);
  return treffer ? { sekunden: Number(treffer[1]), ziel: treffer[2] ?? adresse } : undefined;
}

/** Millisekunden bis zum nächsten Versuch: der Takt der Seite, nach jedem Fehlversuch doppelt so lang. */
export function neuLadenPause(sekunden, fehlversuche) {
  return Math.min(sekunden * 2 ** fehlversuche, Math.max(PAUSE_HOECHSTENS, sekunden)) * 1000;
}

/** Fragt nach Ablauf des Takts, ob das Cockpit antwortet, und lädt das Ziel erst dann. */
export function wartenUndLaden({ sekunden, ziel, holen, warten, laden }) {
  let fehlversuche = 0;
  const versuchen = async () => {
    if (await erreichbar(holen)) {
      laden(ziel);
      return;
    }
    fehlversuche += 1;
    warten(versuchen, neuLadenPause(sekunden, fehlversuche));
  };
  warten(versuchen, neuLadenPause(sekunden, 0));
}

/** Das fällige Neuladen einer selbst aktualisierenden Seite: nur, wenn das Cockpit antwortet und es danach noch fällig ist. */
export async function aktualisierenVersuchen({ faellig, holen, laden }) {
  if (faellig() && (await erreichbar(holen)) && faellig()) {
    laden();
  }
}

function neuLadenEinrichten() {
  const angabe = neuLadenLesen(document.querySelector('meta[name="neu-laden"]')?.content ?? '', window.location.href);
  if (angabe) {
    wartenUndLaden({
      ...angabe,
      holen: (ziel, angaben) => window.fetch(ziel, angaben),
      warten: (weiter, ms) => window.setTimeout(weiter, ms),
      laden: (ziel) => window.location.replace(ziel),
    });
  }
}

const EINGABE = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const KEIN_INHALT = new Set(['hidden', 'submit', 'button', 'reset', 'image']);

/** Ob jemand gerade etwas eingibt: ein Eingabefeld hat den Fokus, oder ein Feld weicht vom geladenen Wert ab. */
export function formularBeschaeftigt(dokument) {
  const aktiv = dokument.activeElement;
  if (aktiv && (EINGABE.has(aktiv.tagName) || aktiv.isContentEditable)) {
    return true;
  }
  for (const feld of dokument.querySelectorAll('input, textarea, select')) {
    if (KEIN_INHALT.has(feld.type)) {
      continue;
    }
    // Eine Auswahl hat kein `defaultValue`; geändert ist sie, wenn eine Option anders gewählt ist als geladen.
    if (feld.options) {
      if ([...feld.options].some((option) => option.selected !== option.defaultSelected)) {
        return true;
      }
      continue;
    }
    if (feld.type === 'checkbox' || feld.type === 'radio' ? feld.checked !== feld.defaultChecked : feld.value !== (feld.defaultValue ?? feld.value)) {
      return true;
    }
  }
  return false;
}

function aktualisierenEinrichten() {
  const markierung = document.querySelector('[data-aktualisieren]');
  if (!markierung) {
    return;
  }
  const taktSekunden = Number(markierung.dataset.aktualisieren);
  const geladenUm = Date.now();
  const faellig = () =>
    neuLadenFaellig({
      jetzt: Date.now(),
      geladenUm,
      taktSekunden,
      sichtbar: document.visibilityState === 'visible',
      online: navigator.onLine !== false,
      beschaeftigt: formularBeschaeftigt(document) || document.querySelector('[data-posteingang][open]') !== null,
    });
  let fragt = false;
  const pruefen = async () => {
    if (fragt) {
      return;
    }
    fragt = true;
    await aktualisierenVersuchen({
      faellig,
      holen: (ziel, angaben) => window.fetch(ziel, angaben),
      laden: () => window.location.reload(),
    });
    fragt = false;
  };
  window.setInterval(pruefen, PRUEFEN_ALLE_MS);
  document.addEventListener('visibilitychange', pruefen);
}

/** base64url → Bytes, für `applicationServerKey`. */
export function schluesselBytes(schluessel) {
  const base64 = schluessel.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (schluessel.length % 4)) % 4);
  return Uint8Array.from(atob(base64), (zeichen) => zeichen.charCodeAt(0));
}

/** Ein iPhone, iPod oder iPad (auch eines, das sich als Mac ausgibt). */
export function istIos(userAgent, plattform, beruehrungspunkte) {
  return /iPad|iPhone|iPod/.test(userAgent) || (plattform === 'MacIntel' && beruehrungspunkte > 1);
}

/**
 * Ob Benachrichtigungen auf diesem Gerät gehen:
 *   * `home_bildschirm` — iPhone/iPad im Browser-Tab: erst „Zum Home-Bildschirm", dann von dort öffnen.
 *   * `nicht_unterstuetzt` — der Browser kann kein Web Push (etwa iOS vor 16.4).
 *   * `abgelehnt` — die Berechtigung ist verweigert; nur in den Einstellungen des Geräts umkehrbar.
 *   * `erlaubt` — die Berechtigung ist erteilt.
 *   * `moeglich` — geht, sobald der Benutzer zustimmt.
 */
export function pushZugang(umgebung) {
  if (umgebung.ios && !umgebung.standalone) {
    return 'home_bildschirm';
  }
  if (!umgebung.serviceWorker || !umgebung.pushManager || !umgebung.notification) {
    return 'nicht_unterstuetzt';
  }
  if (umgebung.erlaubnis === 'denied') {
    return 'abgelehnt';
  }
  if (umgebung.erlaubnis === 'granted') {
    return 'erlaubt';
  }
  return 'moeglich';
}

function umgebungLesen() {
  const benachrichtigung = typeof Notification === 'function' ? Notification : undefined;
  return {
    ios: istIos(navigator.userAgent, navigator.platform, navigator.maxTouchPoints ?? 0),
    standalone: window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
    serviceWorker: 'serviceWorker' in navigator,
    pushManager: 'PushManager' in window,
    notification: benachrichtigung !== undefined,
    erlaubnis: benachrichtigung?.permission,
  };
}

function hinweisZeigen() {
  const bereich = document.querySelector('[data-push-hinweise]');
  if (!bereich) {
    return undefined;
  }
  const zustand = pushZugang(umgebungLesen());
  for (const hinweis of bereich.querySelectorAll('[data-push-zustand]')) {
    hinweis.hidden = hinweis.dataset.pushZustand !== zustand;
  }
  return zustand;
}

async function senden(pfad, daten) {
  const antwort = await fetch(pfad, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(daten),
    credentials: 'same-origin',
  });
  if (!antwort.ok) {
    throw new Error(`Push: ${pfad} antwortete ${antwort.status}`);
  }
}

/** Die Knöpfe „einschalten"/„ausschalten" für dieses Gerät — nur, wo Push überhaupt gehen kann. */
async function steuerungEinrichten(zustand) {
  const steuerung = document.querySelector('[data-push-schluessel]');
  if (!steuerung || (zustand !== 'moeglich' && zustand !== 'erlaubt')) {
    return;
  }
  const registrierung = await navigator.serviceWorker.ready;
  const an = steuerung.querySelector('[data-push-an]');
  const aus = steuerung.querySelector('[data-push-aus]');
  const meldung = steuerung.querySelector('[data-push-meldung]');
  const zeigen = (abo) => {
    steuerung.hidden = false;
    an.hidden = Boolean(abo);
    aus.hidden = !abo;
  };
  const scheitern = () => {
    meldung.hidden = false;
  };
  zeigen(await registrierung.pushManager.getSubscription());

  an.addEventListener('click', async () => {
    try {
      if ((await Notification.requestPermission()) !== 'granted') {
        window.location.reload();
        return;
      }
      const abo = await registrierung.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: schluesselBytes(steuerung.dataset.pushSchluessel),
      });
      await senden('/push/abo', abo.toJSON());
      window.location.reload();
    } catch {
      scheitern();
    }
  });

  aus.addEventListener('click', async () => {
    try {
      const abo = await registrierung.pushManager.getSubscription();
      if (abo) {
        await senden('/push/abmelden', { endpoint: abo.endpoint });
        await abo.unsubscribe();
      }
      window.location.reload();
    } catch {
      scheitern();
    }
  });
}

/** Die Zahl für das App-Symbol aus dem Attribut des Badges, oder `undefined` bei allem, was keine Zahl ≥ 0 ist. */
export function symbolZahl(wert) {
  if (typeof wert !== 'string' || !/^[0-9]{1,6}$/.test(wert)) {
    return undefined;
  }
  return Number(wert);
}

/** Setzt die Zahl am App-Symbol nach dem Badge — nur, wo der Browser es kann; Fehler zählen nicht. */
function symbolZahlSetzen(posteingang) {
  const zahl = symbolZahl(posteingang.querySelector('[data-posteingang-gesamt]')?.dataset.posteingangGesamt);
  if (zahl === undefined || !('setAppBadge' in navigator)) {
    return;
  }
  (zahl === 0 ? navigator.clearAppBadge() : navigator.setAppBadge(zahl)).catch(() => undefined);
}

/** So oft holt der zugeklappte Posteingang seinen Stand neu. */
const POSTEINGANG_ALLE_MS = 60_000;

/**
 * Wählt einen Reiter der Glocke (COPI-259): nur er trägt `aria-selected="true"` und ist per Tab erreichbar (`tabindex`),
 * die Liste blendet über `data-reiter` die Einträge der anderen Gruppen aus. „alle" nimmt den Filter weg. Gibt den
 * gewählten Reiter zurück (`undefined` bei einer unbekannten Wahl; dann bleibt alles, wie es ist).
 */
export function glockeReiterWaehlen(reiter, liste, wahl) {
  const gewaehlt = reiter.find((eintrag) => eintrag.dataset.reiter === wahl);
  if (!gewaehlt) {
    return undefined;
  }
  for (const eintrag of reiter) {
    eintrag.setAttribute('aria-selected', String(eintrag === gewaehlt));
    eintrag.setAttribute('tabindex', eintrag === gewaehlt ? '0' : '-1');
  }
  // Die Liste ist das Tabpanel aller Reiter (Punkt 34): sie nennt den gewählten als Beschriftung.
  if (gewaehlt.id) {
    liste.setAttribute?.('aria-labelledby', gewaehlt.id);
  }
  if (wahl === 'alle') {
    delete liste.dataset.reiter;
  } else {
    liste.dataset.reiter = wahl;
  }
  return gewaehlt;
}

/** Welcher Reiter nach einer Pfeil-, Pos1- oder Ende-Taste dran ist (Reihe mit Umbruch); `undefined` bei jeder anderen Taste. */
export function naechsterReiter(index, taste, anzahl) {
  switch (taste) {
    case 'ArrowRight':
      return (index + 1) % anzahl;
    case 'ArrowLeft':
      return (index - 1 + anzahl) % anzahl;
    case 'Home':
      return 0;
    case 'End':
      return anzahl - 1;
    default:
      return undefined;
  }
}

/** Die Reiter und der Schließen-Knopf im Panel eines Posteingangs (neu eingesetzt oder nachgeladen). */
function panelVerdrahten(panel) {
  const leiste = panel.querySelector('[data-posteingang-reiter]');
  const liste = panel.querySelector('[data-posteingang-liste]');
  if (leiste && liste) {
    leiste.hidden = false;
    const reiter = [...leiste.querySelectorAll('[data-reiter]')];
    for (const [index, eintrag] of reiter.entries()) {
      eintrag.addEventListener('click', () => {
        glockeReiterWaehlen(reiter, liste, eintrag.dataset.reiter);
      });
      eintrag.addEventListener('keydown', (ereignis) => {
        const ziel = naechsterReiter(index, ereignis.key, reiter.length);
        if (ziel !== undefined) {
          ereignis.preventDefault();
          glockeReiterWaehlen(reiter, liste, reiter[ziel].dataset.reiter)?.focus();
        }
      });
    }
  }
  for (const knopf of panel.querySelectorAll('[data-posteingang-schliessen]')) {
    knopf.addEventListener('click', () => {
      const posteingang = knopf.closest('[data-posteingang]');
      if (posteingang) {
        posteingang.open = false;
      }
    });
  }
}

/** Die Adresse des Panels samt den gelesenen Einträgen (Punkt 30); der Takt holt sie ohne. */
const GELESEN_ADRESSE = '/posteingang?gelesene=1';

/**
 * Die gelesenen Einträge der Glocke (Punkt 30): erst beim ersten Öffnen holt das Skript das Panel samt ihnen und setzt es
 * anstelle des alten ein (`parsen` macht aus dem HTML das neue Panel, `verdrahten` hängt seine Reiter an). Schlägt das fehl
 * oder ist die Glocke inzwischen zu, bleibt alles, wie es war, und das nächste Öffnen versucht es noch einmal. Gibt zurück,
 * ob das Panel ersetzt wurde.
 */
export async function gelesenNachladen(posteingang, holen, parsen, verdrahten) {
  if (posteingang.dataset.gelesen === 'geladen') {
    return false;
  }
  posteingang.dataset.gelesen = 'geladen';
  try {
    const antwort = await holen(GELESEN_ADRESSE, { credentials: 'same-origin', headers: { accept: 'text/html' } });
    if (!antwort.ok) {
      throw new Error('status');
    }
    const neu = parsen(await antwort.text());
    const alt = posteingang.querySelector('.posteingang-panel');
    if (!neu || !alt || !posteingang.open) {
      throw new Error('verworfen');
    }
    alt.replaceWith(neu);
    verdrahten(neu);
    return true;
  } catch {
    delete posteingang.dataset.gelesen;
    return false;
  }
}

/**
 * Escape für die Glocke (Punkt 26): schließt sie, wenn sie offen ist, nimmt den Tastendruck (`preventDefault`) und gibt den
 * Fokus an den Knopf zurück. Die Schublade schließt bei einem genommenen Tastendruck nicht mit: Escape schließt nur das
 * oberste Element. Gibt zurück, ob die Glocke geschlossen wurde.
 */
export function glockeEscape(ereignis, offen) {
  if (ereignis.key !== 'Escape' || !offen) {
    return false;
  }
  ereignis.preventDefault();
  offen.open = false;
  offen.querySelector('summary')?.focus();
  return true;
}

function posteingangEinrichten() {
  const erster = document.querySelector('[data-posteingang]');
  if (!erster) {
    return;
  }
  panelVerdrahten(erster);
  symbolZahlSetzen(erster);
  // Ziel eines Push (COPI-116): den Posteingang aufklappen, die Marke aus der Adresse nehmen.
  if (window.location.hash === '#posteingang') {
    erster.open = true;
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  // In der Erfassungsphase, damit die Glocke den Tastendruck vor der Schublade nimmt (Punkt 26).
  document.addEventListener('keydown', (ereignis) => glockeEscape(ereignis, document.querySelector('[data-posteingang][open]')), true);
  const panelParsen = (html) => {
    const vorlage = document.createElement('template');
    vorlage.innerHTML = html.trim();
    return vorlage.content.querySelector('.posteingang-panel');
  };
  document.addEventListener(
    'toggle',
    (ereignis) => {
      const glocke = ereignis.target;
      if (glocke?.matches?.('details[data-posteingang]') && glocke.open) {
        gelesenNachladen(glocke, (adresse, optionen) => fetch(adresse, optionen), panelParsen, panelVerdrahten).catch(() => undefined);
      }
    },
    true,
  );
  document.addEventListener('click', (ereignis) => {
    const offen = document.querySelector('[data-posteingang][open]');
    if (offen && ereignis.target && !offen.contains(ereignis.target)) {
      offen.open = false;
    }
  });
  const holen = async () => {
    const aktuell = document.querySelector('[data-posteingang]');
    if (!aktuell || aktuell.open || document.visibilityState !== 'visible' || navigator.onLine === false) {
      return;
    }
    try {
      const antwort = await fetch('/posteingang', { credentials: 'same-origin', headers: { accept: 'text/html' } });
      if (!antwort.ok || aktuell.open) {
        return;
      }
      const vorlage = document.createElement('template');
      vorlage.innerHTML = (await antwort.text()).trim();
      const neu = vorlage.content.querySelector('[data-posteingang]');
      if (neu) {
        aktuell.replaceWith(neu);
        panelVerdrahten(neu);
        symbolZahlSetzen(neu);
      }
    } catch {
      // Beim nächsten Takt wieder.
    }
  };
  window.setInterval(holen, POSTEINGANG_ALLE_MS);
  document.addEventListener('visibilitychange', holen);
}

/** „Text kopieren" (7.): Knöpfe zeigen und verdrahten. */
function kopierenEinrichten() {
  if (!navigator.clipboard) {
    return;
  }
  for (const knopf of document.querySelectorAll('[data-kopieren]')) {
    knopf.hidden = false;
    knopf.addEventListener('click', async () => {
      const quelle = document.getElementById(knopf.dataset.kopieren ?? '');
      const beschriftung = knopf.querySelector('[data-kopieren-text]');
      if (!quelle) {
        return;
      }
      try {
        await navigator.clipboard.writeText(quelle.textContent ?? '');
        if (beschriftung) {
          beschriftung.textContent = 'Kopiert';
        }
      } catch {
        if (beschriftung) {
          beschriftung.textContent = 'Bitte markieren und kopieren';
        }
      }
    });
  }
}

/** Ob ein Bereich offen ist (8.): der gemerkte Stand, sonst der des Servers. */
export function bereichOffen(gemerkt, standard) {
  return gemerkt === 'auf' ? true : gemerkt === 'zu' ? false : standard;
}

/** Aufklappbare Bereiche (8.): gemerkten Stand anwenden und jedes Auf- und Zuklappen merken. */
function bereicheEinrichten() {
  for (const bereich of document.querySelectorAll('details[data-merken]')) {
    const schluessel = `cockpit-bereich:${bereich.dataset.merken ?? ''}`;
    try {
      // Die Gruppe mit der Seite, auf der man ist, bleibt offen, auch wenn sie zuletzt zugeklappt wurde.
      bereich.open = bereich.querySelector('[aria-current="page"]') !== null || bereichOffen(window.localStorage.getItem(schluessel), bereich.open);
    } catch {
      // Ohne Speicher bleibt der Stand des Servers.
    }
    bereich.addEventListener('toggle', () => {
      try {
        window.localStorage.setItem(schluessel, bereich.open ? 'auf' : 'zu');
      } catch {
        // Ohne Speicher wird nichts gemerkt.
      }
    });
  }
}

/** Die Schublade der Seitennavigation (9.): Knopf, Hintergrund, Escape und Fokus. */
export function schubladeVerdrahten(dokument) {
  const knopf = dokument.querySelector('[data-schublade-oeffnen]');
  if (!knopf) {
    return;
  }
  let offen = false;
  const schublade = dokument.querySelector('#schublade');
  // Offen ist die Schublade ein modaler Dialog: Seite und Sprunglink sind `inert`, der Fokus bleibt in ihr.
  const hinterGrund = ['.app-spalte', 'a.ueberspringen'].map((auswahl) => dokument.querySelector(auswahl));
  const modalSetzen = (neu) => {
    for (const element of hinterGrund) {
      if (neu) {
        element?.setAttribute('inert', '');
      } else {
        element?.removeAttribute('inert');
      }
    }
    if (neu) {
      schublade?.setAttribute('role', 'dialog');
      schublade?.setAttribute('aria-modal', 'true');
    } else {
      schublade?.removeAttribute('role');
      schublade?.removeAttribute('aria-modal');
    }
  };
  const setzen = (neu, mitFokus = true) => {
    offen = neu;
    knopf.setAttribute('aria-expanded', String(neu));
    modalSetzen(neu);
    if (neu) {
      dokument.body.classList.add('schublade-offen');
      dokument.querySelector('#schublade a[href]')?.focus();
    } else {
      dokument.body.classList.remove('schublade-offen');
      // Steht `#schublade` in der Adresse, hielte `:target` sie offen: den Anker entfernen, ohne neuen Verlaufseintrag.
      const fenster = dokument.defaultView;
      if (fenster?.location.hash === '#schublade') {
        fenster.history.replaceState(null, '', fenster.location.pathname + fenster.location.search);
      }
      if (mitFokus) {
        knopf.focus();
      }
    }
  };
  // Ab hier steuert das Skript die Schublade; der `:target`-Rückfall in input.css gilt nur ohne diese Klasse.
  dokument.documentElement.classList.add('schublade-js');
  // Steht `#schublade` schon in der Adresse (Link vor dem Laden des Skripts, Neuladen, Zurück), ist sie offen: den Zustand angleichen.
  if (dokument.defaultView?.location.hash === '#schublade') {
    setzen(true);
  }
  // Die Elemente sind ohne Skript Links auf `#schublade` bzw. `#` (CSS `:target`); mit Skript ersetzt `setzen` den Sprung.
  knopf.addEventListener('click', (ereignis) => {
    ereignis.preventDefault();
    setzen(true);
  });
  for (const zu of dokument.querySelectorAll('[data-schublade-schliessen]')) {
    zu.addEventListener('click', (ereignis) => {
      ereignis.preventDefault();
      setzen(false);
    });
  }
  // Ab `lg` (wie in input.css) ist die Schublade die feste Seitenleiste: ein offener Zustand würde die Seite dahinter sperren.
  dokument.defaultView?.matchMedia('(min-width: 1024px)').addEventListener('change', (ereignis) => {
    if (ereignis.matches && offen) {
      setzen(false, false);
    }
  });
  dokument.addEventListener('keydown', (ereignis) => {
    if (ereignis.key === 'Escape' && offen && !ereignis.defaultPrevented) {
      setzen(false);
    }
  });
}

if (typeof document !== 'undefined') {
  schubladeVerdrahten(document);
  bereicheEinrichten();
  posteingangEinrichten();
  kopierenEinrichten();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
  }
  aktualisierenEinrichten();
  neuLadenEinrichten();
  const zustand = hinweisZeigen();
  if (zustand && 'serviceWorker' in navigator) {
    steuerungEinrichten(zustand).catch(() => undefined);
  }
}
