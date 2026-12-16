/**
 * Meldungen rund um die Admin-Vertretung und die Betreuer-Personen als Kern-Ereignisse (COPI-259, E5/E9).
 *
 * `vertretungAktionMelden`: eine Aktion der vertretenden Person als `kern.admin-vertretung` (Einladung, zurückgesetzter zweiter
 * Faktor, beantragte Adresse). Nur wer gerade vertritt löst es aus; die Betriebs-Admins bekommen die Sicherheitsmail. Das Ereignis
 * hält nur Kennungen: `rolle` bei der Einladung (die künftige Rolle), sonst `konto` (die Konto-ID); die Namen stehen erst in der
 * Mail. Jede Meldung ist eine Folge, keine Bedingung: ein Fehler macht die Handlung nicht rückgängig.
 *
 * Liegt bei den Ereignissen, nicht unter `src/mail`: es meldet nur, die Mail baut erst die Zustellung. So darf auch das
 * Server-Kommando (Übergabe) es nutzen, ohne selbst etwas aus dem Mailversand zu importieren.
 */
import type { Zugang } from '../auth/berechtigung.js';
import type { VertretungAktion } from './kern-ereignisse.js';
import { kernEreignisMelden, type MeldeUmgebung } from './melden.js';

export async function vertretungAktionMelden(umgebung: MeldeUmgebung, zugang: Zugang, aktion: VertretungAktion, ziel: { readonly rolle: string } | { readonly konto: string }): Promise<void> {
  if (zugang.vertretungBis === undefined || zugang.benutzerId === undefined) {
    return;
  }
  await kernEreignisMelden(umgebung, { schluessel: 'kern.admin-vertretung', betrifft: zugang.benutzerId, daten: { aktion, ...ziel } });
}

/** Meldet Erteilen oder Ende einer Vertretung (`kern.admin-vertretung`): die Person und alle Betriebs-Admins bekommen die Sicherheitsmail (E5). */
export async function vertretungMelden(umgebung: MeldeUmgebung, aktion: 'erteilt' | 'beendet', vertretung: { readonly an: string; readonly bis: Date }): Promise<void> {
  await kernEreignisMelden(umgebung, { schluessel: 'kern.admin-vertretung', betrifft: vertretung.an, daten: { aktion, bis: Math.floor(vertretung.bis.getTime() / 1000) } });
}

/**
 * Meldet die Folgen einer Sperre oder Übergabe: jede dadurch vorzeitig beendete Vertretung wie ein Ende durch den Betriebs-Admin
 * (beide Seiten bekommen die Mail, E5), und bei einer Sperre die gesperrte Person selbst (`kern.betreuer-neu` mit `aktion: gesperrt`,
 * Mail an alle Betriebs-Admins; F4 hält die Zahl der Kern-Ereignisse fest).
 */
export async function betreuungsWechselMelden(umgebung: MeldeUmgebung, folgen: { readonly gesperrt?: string; readonly vertretungen: readonly { readonly an: string; readonly bis: Date }[] }): Promise<void> {
  if (folgen.gesperrt !== undefined) {
    await kernEreignisMelden(umgebung, { schluessel: 'kern.betreuer-neu', betrifft: folgen.gesperrt, daten: { aktion: 'gesperrt' } });
  }
  for (const vertretung of folgen.vertretungen) {
    await vertretungMelden(umgebung, 'beendet', vertretung);
  }
}
