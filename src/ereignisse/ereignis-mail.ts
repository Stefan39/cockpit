/**
 * Der Mailtext eines Sicherheitsereignisses (COPI-259, E9), erst bei der Zustellung aus den Daten des Ereignisses gebaut: das
 * Ereignis hält nur Kennungen und Zahlen, Namen werden hier aus den Konten gelesen (die Mailbauer maskieren sie für HTML). Die
 * Texte sind die der bisherigen Mails; ein Gerätename eines Passkeys steht nicht mehr darin (Freitext gehört nicht in die Daten).
 */
import { ROLLEN_NAMEN } from '../auth/berechtigung.js';
import type { Abfrager } from '../auth/protokoll.js';
import { agentTokenMailBauen } from '../mail/agent-token-mail.js';
import { anmeldungMailBauen } from '../mail/anmeldung-mail.js';
import { vertretungAktionMailBauen, vertretungMailBauen } from '../mail/admin-vertretung-mail.js';
import { betreuerGesperrtMailBauen, betreuerNeuMailBauen } from '../mail/betreuer-neu-mail.js';
import { betriebsAdminEntferntMailBauen, betriebsAdminZugangMailBauen, neuerBetriebsAdminMailBauen } from '../mail/betriebs-admin-zugang-mail.js';
import type { MailInhalt } from '../mail/einladung-mail.js';
import { faktorMailBauen, type FaktorAenderung } from '../mail/faktor-mail.js';
import { vertretungsAktion } from './kern-ereignisse.js';
import type { GespeichertesEreignis } from './speicher.js';

const UNBEKANNT = 'unbekannt';

async function kontoName(db: Abfrager, id: string | undefined): Promise<string> {
  if (id === undefined) {
    return UNBEKANNT;
  }
  const ergebnis = await db.query<{ name: string }>('SELECT name FROM cockpit."user" WHERE id = $1', [id]);
  return ergebnis.rows[0]?.name ?? UNBEKANNT;
}

function sekunden(wert: unknown): Date | undefined {
  return typeof wert === 'number' && wert > 0 ? new Date(wert * 1000) : undefined;
}

const FAKTOR_ARTEN: readonly FaktorAenderung['art'][] = ['passkey_hinzugefuegt', 'passkey_entfernt', 'totp_hinzugefuegt', 'totp_entfernt', 'ersatzcodes_erneuert', 'passwort_geaendert', 'zurueckgesetzt'];

function rolleName(wert: unknown): string {
  return typeof wert === 'string' && wert in ROLLEN_NAMEN ? ROLLEN_NAMEN[wert as keyof typeof ROLLEN_NAMEN] : UNBEKANNT;
}

async function vertretungMail(db: Abfrager, ereignis: GespeichertesEreignis, empfaenger: string): Promise<MailInhalt | undefined> {
  const aktion = vertretungsAktion(ereignis.daten.aktion);
  const wer = await kontoName(db, ereignis.betrifft);
  switch (aktion) {
    case 'erteilt':
    case 'beendet':
      return vertretungMailBauen({ art: aktion, an: empfaenger === ereignis.betrifft ? 'person' : 'admins', name: wer, bis: sekunden(ereignis.daten.bis) }, ereignis.ausgeloestAm);
    case 'einladung':
      return vertretungAktionMailBauen({ vertretung: wer, aktion, konto: rolleName(ereignis.daten.rolle) }, ereignis.ausgeloestAm);
    case 'zuruecksetzen':
    case 'email': {
      const konto = typeof ereignis.daten.konto === 'string' ? ereignis.daten.konto : undefined;
      return vertretungAktionMailBauen({ vertretung: wer, aktion, konto: await kontoName(db, konto) }, ereignis.ausgeloestAm);
    }
    case 'wiederherstellung':
      return betriebsAdminZugangMailBauen({ name: wer }, ereignis.ausgeloestAm);
    case 'admin-eingeladen':
      return neuerBetriebsAdminMailBauen({ art: 'eingeladen', name: wer }, ereignis.ausgeloestAm);
    case 'admin-angelegt':
      return neuerBetriebsAdminMailBauen({ art: 'angelegt', name: wer }, ereignis.ausgeloestAm);
    case 'admin-entfernt':
      return betriebsAdminEntferntMailBauen({ name: wer }, ereignis.ausgeloestAm);
    case undefined:
      return undefined;
  }
}

/** Der Inhalt der Mail für `empfaenger` (Konto-ID), oder `undefined`, wenn es zu diesem Ereignis keine Mail gibt. */
export async function ereignisMailBauen(db: Abfrager, ereignis: GespeichertesEreignis, empfaenger: string): Promise<MailInhalt | undefined> {
  switch (ereignis.schluessel) {
    case 'kern.anmeldung-neu':
      return anmeldungMailBauen(ereignis.ausgeloestAm);
    case 'kern.betreuer-neu': {
      const name = await kontoName(db, ereignis.betrifft);
      return ereignis.daten.aktion === 'gesperrt' ? betreuerGesperrtMailBauen({ name }, ereignis.ausgeloestAm) : betreuerNeuMailBauen({ name, gueltigBis: sekunden(ereignis.daten.gueltig_bis) }, ereignis.ausgeloestAm);
    }
    case 'kern.faktor-geaendert': {
      const art = FAKTOR_ARTEN.find((kandidat) => kandidat === ereignis.daten.art);
      return art === undefined ? undefined : faktorMailBauen({ art }, ereignis.ausgeloestAm);
    }
    case 'kern.admin-vertretung':
      return vertretungMail(db, ereignis, empfaenger);
    case 'kern.agent-token-neu':
      return agentTokenMailBauen(ereignis.ausgeloestAm);
    default:
      return undefined;
  }
}
