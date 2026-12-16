/**
 * Umstieg bestehender Instanzen auf 2.0 (COPI-259, E11): der Befehl `umstellen-2-0`.
 *
 * `umstellPlanBauen` liest nur und rechnet, was zu tun wäre; `umstellPlanAusfuehren` schreibt es in **einer** Transaktion,
 * mit dem Hauptbetreuer als Handelndem (`gesetzt_von`, `erstellt_von`). Es wird nie gelöscht, und was die Instanz schon
 * eingestellt hat (eine Gruppe, eine Zuordnung, ein Rollen-Dashboard), bleibt unberührt und steht unter `uebersprungen`.
 * Darum ändert ein zweiter Lauf nichts.
 *
 * Was entsteht:
 *   * die Gruppen „Module" (offen) und „Weitere Module" (zu);
 *   * Fachmodule der Gruppe „Module", die **nicht** in der Hauptnavigation angeheftet sind, wandern in „Weitere Module";
 *   * je Grundrolle ein Rollen-Dashboard: der Kern-Standard plus `<modul>.uebersicht` der angehefteten Module, die die
 *     Rolle sieht. Die Sicht entscheidet dieselbe Regel wie überall (`widgetKatalog` → `modulZugriffErlaubt`): ein
 *     Betreuer bekommt ein Fachmodul nur mit Freigabe des Betriebs-Admins (COPI-134).
 */
import type pg from 'pg';
import { ALLE_ROLLEN, ROLLEN_NAMEN, type Rolle, type Zugang } from '../auth/berechtigung.js';
import { modulRechteBerechnen } from '../auth/eigene-rollen.js';
import type { Abfrager } from '../auth/protokoll.js';
import { dashboardAnlegen, rollenDashboardsLesen } from '../dashboard/dashboard-speicher.js';
import { KERN_STANDARD_DASHBOARD } from '../dashboard/kern-standard.js';
import { inHauptnavigation } from '../module/block.js';
import { navEinstellungenLesen, navGruppeSetzen, navModulGruppeSetzen } from '../module/manifest/navigation-speicher.js';
import { widgetKatalog, type RegistryStand, type WidgetGroesse } from '../module/manifest/registry.js';

export interface UmstellPlan {
  readonly gruppen: readonly { kennung: string; name: string; reihenfolge: number; standardOffen: boolean }[];
  readonly zuordnung: readonly { modul: string; gruppe: string }[];
  readonly dashboards: readonly { rolle: Rolle; widgets: readonly { schluessel: string; groesse: WidgetGroesse }[] }[];
  readonly uebersprungen: readonly string[];
}

export const GRUPPE_MODULE = 'module';
export const GRUPPE_WEITERE = 'weitere-module';

const GRUPPEN_SOLL = [
  { kennung: GRUPPE_MODULE, name: 'Module', reihenfolge: 1, standardOffen: true },
  { kennung: GRUPPE_WEITERE, name: 'Weitere Module', reihenfolge: 2, standardOffen: false },
] as const;

/** Die alte Sammelmodulkennung der Erweiterungen (vor Task 10): eine Zuordnung darauf wirkt nicht mehr. */
const ALTE_ERWEITERUNG = 'erweiterung';

/** Der Hauptbetreuer: der Handelnde des Umstiegs. `undefined`, wenn es keinen gibt. */
export async function hauptbetreuerLesen(db: Abfrager): Promise<string | undefined> {
  const ergebnis = await db.query<{ id: string }>(`SELECT id FROM cockpit."user" WHERE rolle = 'betreuer' AND betreuer_art = 'haupt' AND geloescht_am IS NULL LIMIT 1`);
  return ergebnis.rows[0]?.id;
}

/** Ein Zugang, der nur die Rolle trägt: reicht für die Sicht auf Module und Widgets (`modulZugriffErlaubt`), mit den Modulrechten der Rolle (COPI-260, F4). */
function zugangDerRolle(rolle: Rolle, registry: RegistryStand): Zugang {
  const zugang: Zugang = { angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: undefined };
  return { ...zugang, modulRechte: modulRechteBerechnen(zugang, [], registry) };
}

function gruppenPlanen(vorhanden: ReadonlySet<string>, uebersprungen: string[]): UmstellPlan['gruppen'] {
  return GRUPPEN_SOLL.filter((gruppe) => {
    const schonDa = vorhanden.has(gruppe.kennung);
    if (schonDa) {
      uebersprungen.push(`Gruppe ${gruppe.kennung}: schon eingestellt`);
    }
    return !schonDa;
  });
}

function zuordnungPlanen(registry: RegistryStand, zuordnung: ReadonlyMap<string, string>, uebersprungen: string[]): UmstellPlan['zuordnung'] {
  const ergebnis: { modul: string; gruppe: string }[] = [];
  for (const modul of registry.module) {
    if (modul.manifest.gruppe.kennung !== GRUPPE_MODULE || inHauptnavigation(modul.block)) {
      continue;
    }
    const eigene = zuordnung.get(modul.kennung);
    if (eigene === undefined) {
      ergebnis.push({ modul: modul.kennung, gruppe: GRUPPE_WEITERE });
    } else {
      uebersprungen.push(`Modul ${modul.kennung}: schon der Gruppe ${eigene} zugeordnet`);
    }
  }
  if (zuordnung.has(ALTE_ERWEITERUNG)) {
    uebersprungen.push(`Zuordnung „${ALTE_ERWEITERUNG}“: veraltet und ohne Wirkung (Erweiterungen heißen jetzt ${ALTE_ERWEITERUNG}.<kennung>); bleibt stehen, nichts wird gelöscht`);
  }
  return ergebnis;
}

function dashboardsPlanen(registry: RegistryStand, vorhandeneRollen: ReadonlySet<Rolle>, uebersprungen: string[]): UmstellPlan['dashboards'] {
  const angeheftet = new Set(registry.module.filter((modul) => inHauptnavigation(modul.block)).map((modul) => modul.kennung));
  const ergebnis: UmstellPlan['dashboards'][number][] = [];
  for (const rolle of ALLE_ROLLEN) {
    if (vorhandeneRollen.has(rolle)) {
      uebersprungen.push(`Rollen-Dashboard ${rolle}: ist schon angelegt`);
      continue;
    }
    const module = widgetKatalog(registry, zugangDerRolle(rolle, registry))
      .filter((eintrag) => eintrag.quelle === 'bestand' && eintrag.schluessel === `${eintrag.modul}.uebersicht` && angeheftet.has(eintrag.modul))
      .sort((a, b) => a.schluessel.localeCompare(b.schluessel))
      .map((eintrag) => ({ schluessel: eintrag.schluessel, groesse: eintrag.groessen.standard }));
    ergebnis.push({ rolle, widgets: [...KERN_STANDARD_DASHBOARD[rolle], ...module] });
  }
  return ergebnis;
}

/** Rechnet den Umstieg aus dem Stand der Datenbank und der Registry; schreibt nie. */
export async function umstellPlanBauen(db: Abfrager, registry: RegistryStand): Promise<UmstellPlan> {
  const [nav, dashboards] = await Promise.all([navEinstellungenLesen(db), rollenDashboardsLesen(db)]);
  const uebersprungen: string[] = [];
  const gruppen = gruppenPlanen(new Set(nav.gruppen.map((gruppe) => gruppe.kennung)), uebersprungen);
  const zuordnung = zuordnungPlanen(registry, nav.zuordnung, uebersprungen);
  const vorhanden = new Set(dashboards.flatMap((dashboard) => (dashboard.rolle === undefined ? [] : [dashboard.rolle])));
  return { gruppen, zuordnung, dashboards: dashboardsPlanen(registry, vorhanden, uebersprungen), uebersprungen };
}

/** Schreibt den Plan in einer Transaktion; `hauptbetreuer` ist die Konto-ID des Handelnden. */
export async function umstellPlanAusfuehren(pool: pg.Pool, plan: UmstellPlan, hauptbetreuer: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const gruppe of plan.gruppen) {
      await navGruppeSetzen(client, { ...gruppe, von: hauptbetreuer });
    }
    for (const eintrag of plan.zuordnung) {
      await navModulGruppeSetzen(client, { ...eintrag, von: hauptbetreuer });
    }
    for (const dashboard of plan.dashboards) {
      await dashboardAnlegen(client, { titel: `Dashboard ${ROLLEN_NAMEN[dashboard.rolle]}`, von: hauptbetreuer, rolle: dashboard.rolle, widgets: dashboard.widgets });
    }
    await client.query('COMMIT');
  } catch (fehler) {
    await client.query('ROLLBACK');
    throw fehler;
  } finally {
    client.release();
  }
}

/** Der Plan als Text für Menschen (stdout). */
export function umstellPlanText(plan: UmstellPlan): string[] {
  const zeilen: string[] = ['Gruppen:'];
  zeilen.push(...(plan.gruppen.length === 0 ? ['  (keine neuen)'] : plan.gruppen.map((g) => `  ${g.kennung}: „${g.name}“, Reihenfolge ${String(g.reihenfolge)}, ${g.standardOffen ? 'offen' : 'zu'}`)));
  zeilen.push('Zuordnungen:');
  zeilen.push(...(plan.zuordnung.length === 0 ? ['  (keine neuen)'] : plan.zuordnung.map((z) => `  ${z.modul} -> ${z.gruppe}`)));
  zeilen.push('Rollen-Dashboards:');
  if (plan.dashboards.length === 0) {
    zeilen.push('  (keine neuen)');
  }
  for (const dashboard of plan.dashboards) {
    zeilen.push(`  ${dashboard.rolle}:`, ...dashboard.widgets.map((w) => `    ${w.schluessel} (${w.groesse})`));
  }
  if (plan.uebersprungen.length > 0) {
    zeilen.push('Übersprungen:', ...plan.uebersprungen.map((text) => `  ${text}`));
  }
  return zeilen;
}
