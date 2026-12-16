/**
 * Meldet eine Aktion der vertretenden Person (COPI-259, E5) als Ereignis `kern.admin-vertretung`: Einladung, zurückgesetzter
 * zweiter Faktor, beantragte Adresse. Nur wer gerade vertritt löst es aus; die Betriebs-Admins bekommen die Sicherheitsmail
 * (E9). Das Ereignis hält nur Kennungen: `rolle` bei der Einladung (die künftige Rolle), sonst `konto` (die Konto-ID); die Namen
 * stehen erst in der Mail. Die Meldung ist eine Folge, keine Bedingung: ein Fehler macht die Aktion nicht rückgängig.
 */
import type { Zugang } from '../auth/berechtigung.js';
import { kernEreignisMelden, type MeldeUmgebung } from '../ereignisse/melden.js';
import type { VertretungAktion } from './admin-vertretung-mail.js';

export async function vertretungAktionMelden(umgebung: MeldeUmgebung, zugang: Zugang, aktion: VertretungAktion, ziel: { readonly rolle: string } | { readonly konto: string }): Promise<void> {
  if (zugang.vertretungBis === undefined || zugang.benutzerId === undefined) {
    return;
  }
  await kernEreignisMelden(umgebung, { schluessel: 'kern.admin-vertretung', betrifft: zugang.benutzerId, daten: { aktion, ...ziel } });
}
