/**
 * Beauftragen an einem Vorgang (COPI-260, `module/auftrag.ts`): `POST /module/:kennung/:id/beauftragen` und
 * `POST /module/:kennung/:id/auftrag-zurueckziehen` — gewöhnliche Formulare der Auftragskarte, ohne Skript, danach `303` auf die
 * Detailseite.
 *
 * Dieselben Prüfungen wie beim Entscheiden, in dieser Reihenfolge: `vorgangAktionPruefer` (Zugriff, Auftrag im Block, Herkunft, das
 * `recht` dieses Auftrags); die signierte Bestätigung, gebunden an Konto, Modul, Vorgang und Auftragskennung, beim Zurückziehen auch an
 * die Nummer; dann die Zeile und `wenn` frisch aus der View; dann, ob das Zielmodul aktiv ist und die Fähigkeit bietet; dann die Anlage.
 * Was der Auftrag enthält, kommt nie aus dem Formular.
 *
 * Zurückziehen geht auch, wenn das Zielmodul fehlt oder die Zeile nicht mehr zu `wenn` passt: ein offener Auftrag soll sich lösen
 * lassen. In der Ansicht als Rolle löst keine der beiden Routen etwas aus (`vorschau-sperre.ts`).
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Zugang } from '../../auth/berechtigung.js';
import { bestaetigungAusstellen, bestaetigungPruefen } from '../../auth/bestaetigung.js';
import { zeitText } from '../../chat/ansicht.js';
import { AUFTRAG_NUMMER, auftragAnlegen, auftragAusZeile, auftragMoeglich, auftragZurueckziehen, zielBietet, type LebenderAuftrag } from '../../module/auftrag.js';
import { beauftragenErlaubt, type AufgeloesterAuftrag } from '../../module/block.js';
import { modulZeileLesen, type ModulZeileRoh } from '../../module/liste-detail.js';
import { aktiveModule, type AktivesModul, type ModulMitAnsicht } from '../../module/modul-speicher.js';
import { modulEingriffErlaubt } from '../../module/sichtbarkeit.js';
import { aktionViews, detailPfad, modulHinweisSenden, type VorgangAktion, type VorgangAktionPruefen } from './modul-ziel.js';
import { nichtGefunden } from './neutral.js';

/** Der Zweck der signierten Bestätigung: getrennt von Sperre, Freigabe und Entscheidung. */
const AUFTRAG_ZWECK = 'auftrag';

const NICHT_VERFUEGBAR = 'Dieses Modul ist gerade nicht verfügbar. Es wurde nichts beauftragt.';

/** Karte und Hinweis, wenn nur die Domains fehlen (`domains_aus` ohne Wert). */
const OHNE_DOMAINS = 'Nicht möglich, solange beim Modul unter „Einrichten“ keine erlaubten Domains eingetragen sind.';

/** Hinweise der Detailseite nach einer Aktion (`?hinweis=`), nur diese festen Werte. */
const AUFTRAG_HINWEISE: Readonly<Record<string, string>> = {
  'auftrag-besteht': 'Diesen Auftrag gibt es schon. Es wurde kein zweiter angelegt; den Stand sehen Sie unten.',
  'auftrag-geaendert': 'Der Stand des Auftrags hat sich inzwischen geändert. Es wurde nichts zurückgezogen; bitte den Stand unten prüfen.',
  'auftrag-nicht-moeglich': 'Dieser Auftrag ist gerade nicht möglich: Der Eintrag hat sich geändert, oder das Zielmodul nimmt ihn nicht an. Es wurde nichts beauftragt.',
  'auftrag-ohne-domains': `${OHNE_DOMAINS} Es wurde nichts beauftragt.`,
};

interface Formular {
  readonly href: string;
  readonly bis: string;
  readonly token: string;
}

/** Eine Karte der Detailseite (`views/partials/auftrag-karte.eta`): der Knopf, der Stand des lebenden Auftrags oder nur der Grund, warum es nicht geht. */
export interface AuftragKarte {
  readonly kennung: string;
  readonly label: string;
  readonly hinweis: string | undefined;
  readonly beauftragen: Formular | undefined;
  readonly auftrag:
    | {
        readonly nummer: string;
        readonly von: string;
        readonly am: string;
        readonly stand: 'beauftragt' | 'in-arbeit' | 'erledigt';
        readonly ergebnis: LebenderAuftrag['ergebnis'];
      }
    | undefined;
  readonly zurueckziehen: Formular | undefined;
}

export interface AuftragRouten {
  /** Die Karten der Detailseite in der Reihenfolge des Blocks; ein Auftrag ohne Stand und ohne möglichen Knopf hat keine. */
  karten(zugang: Zugang | undefined, modul: ModulMitAnsicht, id: string, zeile: ModulZeileRoh, lebende: ReadonlyMap<string, LebenderAuftrag>, aktive: readonly AktivesModul[]): AuftragKarte[];
  /** Der Hinweis zu `?hinweis=`; `undefined` bei jedem anderen Wert. */
  meldung(hinweis: unknown): string | undefined;
}

type AuftragAktion = 'beauftragen' | 'auftrag-zurueckziehen';

type AuftragAnfrage = FastifyRequest<{ Params: { kennung: string; id: string }; Body: Record<string, unknown> | undefined }>;

/** Der Auftrag dieser Kennung im Block; `undefined` ohne den Eingriff oder bei einer unbekannten Kennung. */
function auftragImBlock(modul: ModulMitAnsicht, kennung: unknown): AufgeloesterAuftrag | undefined {
  return beauftragenErlaubt(modul.block) ? modul.block.auftraege?.find((auftrag) => auftrag.kennung === kennung) : undefined;
}

export function registerModulAuftragRoutes(app: FastifyInstance, jetzt: () => Date, vorgangAktionPruefen: VorgangAktionPruefen): AuftragRouten {
  // Nur im Speicher dieses Prozesses: nach einem Neustart gilt keine alte Bestätigung mehr.
  const schluessel = randomBytes(32);

  function formular(konto: string, modul: ModulMitAnsicht, id: string, aktion: AuftragAktion, inhalt: readonly string[]): Formular {
    return {
      href: `${detailPfad(modul.kennung, id)}/${aktion}`,
      ...bestaetigungAusstellen(schluessel, AUFTRAG_ZWECK, [konto, modul.kennung, id, aktion, ...inhalt], jetzt()),
    };
  }

  const karten: AuftragRouten['karten'] = (zugang, modul, id, zeile, lebende, aktive) => {
    if (!beauftragenErlaubt(modul.block)) {
      return [];
    }
    return (modul.block.auftraege ?? []).flatMap((auftrag): AuftragKarte[] => {
      const konto = modulEingriffErlaubt(zugang, modul, auftrag.recht) ? zugang?.benutzerId : undefined;
      const gemeinsam = { kennung: auftrag.kennung, label: auftrag.label, hinweis: auftrag.hinweis };
      const lebend = lebende.get(auftrag.kennung);
      if (lebend !== undefined) {
        const offen = !lebend.angenommen && lebend.ergebnis === undefined;
        return [
          {
            ...gemeinsam,
            // Unter einem erledigten Auftrag hat der Satz zum Knopf nichts mehr zu sagen.
            hinweis: lebend.ergebnis === undefined ? auftrag.hinweis : undefined,
            beauftragen: undefined,
            auftrag: {
              nummer: lebend.id,
              von: lebend.von,
              am: zeitText(lebend.am, jetzt()),
              stand: offen ? 'beauftragt' : lebend.ergebnis === undefined ? 'in-arbeit' : 'erledigt',
              ergebnis: lebend.ergebnis,
            },
            zurueckziehen: konto !== undefined && offen ? formular(konto, modul, id, 'auftrag-zurueckziehen', [auftrag.kennung, lebend.id]) : undefined,
          },
        ];
      }
      if (konto === undefined || !zielBietet(auftrag, aktive) || auftragAusZeile(auftrag, zeile) === undefined) {
        return [];
      }
      if (!auftragMoeglich(auftrag, aktive)) {
        return [{ ...gemeinsam, hinweis: OHNE_DOMAINS, beauftragen: undefined, auftrag: undefined, zurueckziehen: undefined }];
      }
      return [{ ...gemeinsam, beauftragen: formular(konto, modul, id, 'beauftragen', [auftrag.kennung]), auftrag: undefined, zurueckziehen: undefined }];
    });
  };

  /** Gemeinsam für beide Aktionen: Zugriff, Auftrag, Herkunft, Recht, Bestätigung. `undefined`: die Antwort ist gesendet. */
  async function vorbereiten(request: AuftragAnfrage, reply: FastifyReply, aktion: AuftragAktion, inhalt: readonly string[]): Promise<(VorgangAktion & { readonly auftrag: AufgeloesterAuftrag }) | undefined> {
    const body = request.body ?? {};
    const geprueft = await vorgangAktionPruefen(
      request,
      reply,
      (modul) => auftragImBlock(modul, body.auftrag) !== undefined,
      `Auftrag (${aktion})`,
      (modul) => auftragImBlock(modul, body.auftrag)?.recht,
    );
    const auftrag = geprueft === undefined ? undefined : auftragImBlock(geprueft.modul, body.auftrag);
    if (geprueft === undefined || auftrag === undefined) {
      return undefined;
    }
    const { modul, konto, id, detail } = geprueft;
    if (!bestaetigungPruefen(schluessel, body, AUFTRAG_ZWECK, [konto, modul.kennung, id, aktion, auftrag.kennung, ...inhalt], jetzt())) {
      request.log.warn({ aktion }, 'Auftrag: Bestätigung ungültig oder abgelaufen');
      await reply.redirect(`${detail}?hinweis=abgelaufen`, 303);
      return undefined;
    }
    return { ...geprueft, auftrag };
  }

  app.post('/module/:kennung/:id/beauftragen', async (request: AuftragAnfrage, reply) => {
    const geprueft = await vorbereiten(request, reply, 'beauftragen', []);
    if (geprueft === undefined) {
      return reply;
    }
    const { zugang, modul, db, konto, id, detail, auftrag } = geprueft;
    const gelesen = await modulZeileLesen(aktionViews(geprueft), modul, id, request.log);
    if (!gelesen.ok) {
      return modulHinweisSenden(app, reply, zugang, 503, NICHT_VERFUEGBAR, detail);
    }
    if (gelesen.wert === undefined) {
      await nichtGefunden(app, reply);
      return reply;
    }
    const inhalt = auftragAusZeile(auftrag, gelesen.wert);
    const aktive = await aktiveModule(db);
    if (inhalt === undefined || !zielBietet(auftrag, aktive)) {
      request.log.warn('Auftrag: an dieser Zeile oder an dieses Modul nicht möglich');
      return reply.redirect(`${detail}?hinweis=auftrag-nicht-moeglich`, 303);
    }
    if (!auftragMoeglich(auftrag, aktive)) {
      request.log.warn('Auftrag: keine erlaubten Domains eingetragen');
      return reply.redirect(`${detail}?hinweis=auftrag-ohne-domains`, 303);
    }
    const angelegt = await auftragAnlegen(db, { modul: modul.kennung, vorgangId: id }, auftrag, inhalt, konto);
    request.log.info({ gelungen: angelegt }, 'Auftrag angelegt');
    return reply.redirect(angelegt ? detail : `${detail}?hinweis=auftrag-besteht`, 303);
  });

  app.post('/module/:kennung/:id/auftrag-zurueckziehen', async (request: AuftragAnfrage, reply) => {
    const roh = request.body?.nummer;
    const nummer = typeof roh === 'string' && AUFTRAG_NUMMER.test(roh) ? roh : '';
    const geprueft = await vorbereiten(request, reply, 'auftrag-zurueckziehen', [nummer]);
    if (geprueft === undefined) {
      return reply;
    }
    const { modul, db, konto, id, detail, auftrag } = geprueft;
    const zurueck = await auftragZurueckziehen(db, { modul: modul.kennung, vorgangId: id }, auftrag.kennung, nummer, konto);
    request.log.info({ gelungen: zurueck }, 'Auftrag zurückgezogen');
    return reply.redirect(zurueck ? detail : `${detail}?hinweis=auftrag-geaendert`, 303);
  });

  return { karten, meldung: (hinweis) => (typeof hinweis === 'string' && Object.hasOwn(AUFTRAG_HINWEISE, hinweis) ? AUFTRAG_HINWEISE[hinweis] : undefined) };
}
