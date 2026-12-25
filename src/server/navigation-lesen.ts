/**
 * Reichert einen `ZugangLesen` um die Navigationsgruppen an (COPI-259): die Menüeinträge der Registry (nur, was dieser
 * Zugang sehen darf, `menueEintraege`), die Einträge der Erweiterungen (`zugang.erweiterungen`) und die Einstellungen der
 * Instanz werden zu `zugang.navigation`. Hängt deshalb hinter `zugangLesenMitErweiterungen` und `zugangLesenMitFreigaben`.
 *
 * Für jede Anfrage außer dem Ereignisstrom und den Widget-Fragmenten (`ohneSeitenrahmen`), nicht nur für GET: auch eine Seite, die ein POST nach einem Formularfehler
 * rendert, zeigt die Gruppen. Das kostet bei einem reinen Redirect-POST zwei Lesezugriffe, die Entscheidung trifft erst
 * die Route. Scheitert das Lesen (Datenbank, Registry), bleibt die Navigation
 * leer und die Seite lädt trotzdem; ein einzelnes fehlerhaftes Manifest steht in `fehlerhafte` und fehlt still.
 */
import type pg from 'pg';
import { ohneSeitenrahmen, type Zugang, type ZugangLesen } from '../auth/berechtigung.js';
import { navGruppenBilden } from '../module/manifest/navigation-gruppen.js';
import { navEinstellungenLesen } from '../module/manifest/navigation-speicher.js';
import { menueEintraege } from '../module/manifest/registry.js';
import { angemeldetMitFaktor } from '../module/sichtbarkeit.js';
import { registryJeAnfrage } from './registry-je-anfrage.js';

/** `geladenerCode`: die Inhaltssummen der Pakete, deren Code dieser Prozess geladen hat (`menueEintraege`). */
export function zugangLesenMitNavigation(basis: ZugangLesen, pool: pg.Pool, geladenerCode?: ReadonlySet<string>): ZugangLesen {
  return async (request): Promise<Zugang> => {
    const zugang = await basis(request);
    if (ohneSeitenrahmen(request) || !angemeldetMitFaktor(zugang)) {
      return zugang;
    }
    try {
      const [stand, einstellungen] = await Promise.all([registryJeAnfrage(request, pool), navEinstellungenLesen(pool)]);
      const gruppen = navGruppenBilden(menueEintraege(stand, zugang, geladenerCode), zugang.erweiterungen ?? [], einstellungen);
      return { ...zugang, navigation: { gruppen } };
    } catch (fehler) {
      request.log.warn({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Navigation: Gruppen konnten nicht gelesen werden');
      return zugang;
    }
  };
}
