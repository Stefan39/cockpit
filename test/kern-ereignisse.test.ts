import { describe, expect, it, vi } from 'vitest';
import { datenGueltig, ereignisAusloesen } from '../src/ereignisse/ausloesen.js';
import { ereignisMailBauen } from '../src/ereignisse/ereignis-mail.js';
import { glockenTitel, KERN_KATALOG, mailEmpfaenger, ereignisTitel } from '../src/ereignisse/kern-ereignisse.js';
import type { GespeichertesEreignis } from '../src/ereignisse/speicher.js';

const NAMEN: Record<string, string> = { admin: 'Anna <b>Admin</b>', person: 'Paula', konto: 'Karl' };
const abfrager = {
  query: vi.fn((_sql: string, werte?: unknown[]) => Promise.resolve({ rows: [{ name: NAMEN[String(werte?.[0])] }].filter((zeile) => zeile.name !== undefined) })),
} as unknown as Parameters<typeof ereignisMailBauen>[0];

const AM = new Date('2026-12-16T09:30:00Z');

function ereignis(schluessel: string, daten: GespeichertesEreignis['daten'], betrifft: string | undefined = 'person'): GespeichertesEreignis {
  return { id: 1, schluessel, betrifft, daten, ausgeloestAm: AM };
}

describe('Kern-Ereignisse', () => {
  it('kennt genau die elf Ereignisse des Kerns mit ihrer Schwere', () => {
    expect(KERN_KATALOG.map((art) => art.schluessel)).toEqual(['kern.anmeldung-neu', 'kern.betreuer-neu', 'kern.faktor-geaendert', 'kern.admin-vertretung', 'kern.agent-token-neu', 'kern.update-verfuegbar', 'kern.update-fehlgeschlagen', 'kern.modul-update', 'kern.modul-code-gestoert', 'kern.modul-miete', 'kern.freigabe-offen']);
    expect(KERN_KATALOG.filter((art) => art.schwere === 'sicherheit')).toHaveLength(5);
    expect(KERN_KATALOG.find((art) => art.schluessel === 'kern.modul-update')).toMatchObject({ schwere: 'achtung', recht: 'module_installieren' });
  });

  it('nennt beim Modul-Update Kennung und Version, ohne Version nur den Namen', () => {
    expect(ereignisTitel('kern.modul-update', { modul: 'lager', version: '1_2_0' }, 'Modul-Update verfügbar')).toBe('Modul-Update verfügbar: lager 1.2.0');
    expect(ereignisTitel('kern.modul-update', { modul: 'lager' }, 'Modul-Update verfügbar')).toBe('Modul-Update verfügbar');
    // Der Zusatz einer Vorabversion ist Text der Quelle und könnte als Adresse gelesen werden: er geht nicht nach außen.
    expect(ereignisTitel('kern.modul-update', { modul: 'lager', version: '2_0_0-evil_example_com' }, 'Modul-Update verfügbar')).toBe('Modul-Update verfügbar: lager 2.0.0 (Vorabversion)');
    expect(ereignisTitel('kern.modul-update', { modul: 'lager', version: 'evil_example_com' }, 'Modul-Update verfügbar')).toBe('Modul-Update verfügbar');
  });

  it('nennt bei gestörtem Modulcode die Kennung des Moduls, Schwere Störung', () => {
    expect(KERN_KATALOG.find((art) => art.schluessel === 'kern.modul-code-gestoert')).toMatchObject({ schwere: 'stoerung', recht: 'module_installieren' });
    expect(ereignisTitel('kern.modul-code-gestoert', { modul: 'lager', meldung: 7 }, 'Modul mit Code gestört')).toBe('Modul mit Code gestört: lager');
  });

  it('führt beim gescheiterten Update nur den Namen, Schwere Störung, für alle mit `technik_sehen`', () => {
    expect(KERN_KATALOG.find((art) => art.schluessel === 'kern.update-fehlgeschlagen')).toMatchObject({ schwere: 'stoerung', recht: 'technik_sehen' });
    expect(glockenTitel('kern.update-fehlgeschlagen', { eingriff: 7, art: 'cockpit-image' })).toBe('Update fehlgeschlagen');
    expect(mailEmpfaenger('kern.update-fehlgeschlagen', {})).toEqual({ betrifft: false, admins: false });
  });

  it('schickt die Mail an das betroffene Konto, bei Betreuung und Vertretung auch an die Betriebs-Admins', () => {
    expect(mailEmpfaenger('kern.anmeldung-neu', {})).toEqual({ betrifft: true, admins: false });
    expect(mailEmpfaenger('kern.faktor-geaendert', {})).toEqual({ betrifft: true, admins: false });
    expect(mailEmpfaenger('kern.betreuer-neu', {})).toEqual({ betrifft: false, admins: true });
    expect(mailEmpfaenger('kern.admin-vertretung', { aktion: 'erteilt' })).toEqual({ betrifft: true, admins: true });
    expect(mailEmpfaenger('kern.admin-vertretung', { aktion: 'einladung' })).toEqual({ betrifft: false, admins: true });
    expect(mailEmpfaenger('kern.agent-token-neu', {})).toEqual({ betrifft: false, admins: true });
    expect(mailEmpfaenger('kern.update-verfuegbar', {})).toEqual({ betrifft: false, admins: false });
    expect(mailEmpfaenger('kern.modul-update', {})).toEqual({ betrifft: false, admins: false });
    expect(mailEmpfaenger('kern.freigabe-offen', { anzahl: 2 })).toEqual({ betrifft: false, admins: false });
  });

  it('lässt in den Daten nur Kennungen, Zahlen und Wahrheitswerte zu', () => {
    expect(datenGueltig({ aktion: 'erteilt', bis: 1_800_000_000, rueckgang: false, konto: 'a1B2c3-d4_E5' })).toBe(true);
    expect(datenGueltig({ name: 'Max Muster' })).toBe(false);
    expect(datenGueltig({ mail: 'max@example.org' })).toBe(false);
    expect(datenGueltig({ token: 'x'.repeat(43) })).toBe(false);
    expect(datenGueltig({ 'Falscher Schluessel': 1 })).toBe(false);
    expect(datenGueltig({ zahl: Number.NaN })).toBe(false);
  });

  it('speichert bei unbekanntem Schlüssel oder Freitext nichts und wirft nicht', async () => {
    const db = { query: vi.fn() };
    expect(await ereignisAusloesen(db as never, { schluessel: 'gibt.es-nicht' }, KERN_KATALOG)).toBeUndefined();
    expect(await ereignisAusloesen(db as never, { schluessel: 'kern.faktor-geaendert', betrifft: 'a', daten: { art: 'ein Satz mit Leerzeichen' } }, KERN_KATALOG)).toBeUndefined();
    expect(await ereignisAusloesen(db as never, { schluessel: 'kern.faktor-geaendert', betrifft: 'max@example.org' }, KERN_KATALOG)).toBeUndefined();
    expect(db.query).not.toHaveBeenCalled();
  });

  it('nennt eine Ablehnung im Log nur mit Schlüssel und Grundcode, nie mit Werten', async () => {
    const log = { error: vi.fn(), warn: vi.fn() };
    const db = { query: vi.fn() } as never;
    await ereignisAusloesen(db, { schluessel: 'kern.faktor-geaendert', betrifft: 'a', daten: { art: 'Geheimer Satz' } }, KERN_KATALOG, { log });
    await ereignisAusloesen(db, { schluessel: 'gibt.es-nicht' }, KERN_KATALOG, { log });
    await ereignisAusloesen(db, { schluessel: 'Unsinn mit Leerzeichen.x' as never }, KERN_KATALOG, { log });
    await ereignisAusloesen(db, { schluessel: 'kern.anmeldung-neu', betrifft: 'max@example.org' }, KERN_KATALOG, { log });
    expect(log.warn.mock.calls).toEqual([
      [{ schluessel: 'kern.faktor-geaendert', grund: 'daten-ungueltig' }, 'Ereignis abgelehnt'],
      [{ schluessel: 'gibt.es-nicht', grund: 'schluessel-unbekannt' }, 'Ereignis abgelehnt'],
      [{ schluessel: 'ungueltig', grund: 'schluessel-unbekannt' }, 'Ereignis abgelehnt'],
      [{ schluessel: 'kern.anmeldung-neu', grund: 'betrifft-ungueltig' }, 'Ereignis abgelehnt'],
    ]);
  });

  it('wirft auch bei einem Fehler der Datenbank nicht und nennt ihn im Log', async () => {
    const log = { error: vi.fn() };
    const db = { query: vi.fn(() => Promise.reject(new Error('Verbindung weg'))) };
    expect(await ereignisAusloesen(db as never, { schluessel: 'kern.anmeldung-neu', betrifft: 'a' }, KERN_KATALOG, { log })).toBeUndefined();
    expect(log.error).toHaveBeenCalledWith({ grund: 'Verbindung weg' }, 'Ereignis nicht gespeichert');
  });

  it('legt Mail-Zustellungen nur für Sicherheitsereignisse an, nie ohne Mailversand', async () => {
    const db = { query: vi.fn(() => Promise.resolve({ rows: [{ id: '7' }] })) };
    await ereignisAusloesen(db as never, { schluessel: 'kern.update-verfuegbar', daten: { ziel: 'abc123' } }, KERN_KATALOG);
    await ereignisAusloesen(db as never, { schluessel: 'kern.anmeldung-neu', betrifft: 'a' }, KERN_KATALOG, { mail: false });
    await ereignisAusloesen(db as never, { schluessel: 'kern.anmeldung-neu', betrifft: 'a' }, KERN_KATALOG);
    const speichern = db.query.mock.calls.map((aufruf) => aufruf as unknown as [string, unknown[]]).filter(([sql]) => sql.includes('INSERT INTO cockpit.ereignis '));
    const werte = speichern.map(([, parameter]) => parameter.slice(4, 6));
    expect(werte).toEqual([
      [false, false],
      [false, false],
      [true, false],
    ]);
  });

  describe('Mailtext aus den Daten', () => {
    it('baut die Mail zur neuen Anmeldung ohne Gerät und Adresse', async () => {
      const mail = await ereignisMailBauen(abfrager, ereignis('kern.anmeldung-neu', {}), 'person');
      expect(mail?.betreff).toBe('Neue Anmeldung in Ihrem Cockpit-Zugang');
      expect(mail?.text).not.toContain('@');
    });

    it('maskiert den Namen der neuen Betreuer-Person in HTML und nennt die Befristung', async () => {
      const mail = await ereignisMailBauen(abfrager, ereignis('kern.betreuer-neu', { gueltig_bis: Date.parse('2026-12-31T23:00:00Z') / 1000 }, 'admin'), 'x');
      expect(mail?.betreff).toBe('Neue Person in der Betreuung');
      expect(mail?.html).toContain('Anna &lt;b&gt;Admin&lt;/b&gt;');
      expect(mail?.html).not.toContain('<b>Admin');
      expect(mail?.text).toContain('Der Zugang gilt bis zum');
      expect((await ereignisMailBauen(abfrager, ereignis('kern.betreuer-neu', {}, 'admin'), 'x'))?.text).toContain('unbefristet');
    });

    it('nennt bei einem Passkey nur die Art, ohne Gerätenamen', async () => {
      const mail = await ereignisMailBauen(abfrager, ereignis('kern.faktor-geaendert', { art: 'passkey_entfernt' }), 'person');
      expect(mail?.betreff).toBe('Passkey aus Ihrem Cockpit-Zugang entfernt');
      expect(mail?.text).toContain('ein Passkey entfernt');
      expect(await ereignisMailBauen(abfrager, ereignis('kern.faktor-geaendert', { art: 'unsinn' }), 'person')).toBeUndefined();
    });

    it('unterscheidet bei der Vertretung die Person von den Betriebs-Admins', async () => {
      const daten = { aktion: 'erteilt', bis: Date.parse('2026-12-31T23:00:00Z') / 1000 };
      const anPerson = await ereignisMailBauen(abfrager, ereignis('kern.admin-vertretung', daten), 'person');
      const anAdmins = await ereignisMailBauen(abfrager, ereignis('kern.admin-vertretung', daten), 'admin');
      expect(anPerson?.text).toContain('hat Ihnen der Betriebs-Admin die Vertretung erteilt');
      expect(anAdmins?.text).toContain('„Paula“ aus der Betreuung');
    });

    it('baut die Mails zu den Aktionen der Vertretung und zur Wiederherstellung aus Kennungen', async () => {
      const einladung = await ereignisMailBauen(abfrager, ereignis('kern.admin-vertretung', { aktion: 'einladung', rolle: 'betrieb_mitarbeiter' }), 'admin');
      expect(einladung?.text).toContain('Rolle: Mitarbeiter');
      const zuruecksetzen = await ereignisMailBauen(abfrager, ereignis('kern.admin-vertretung', { aktion: 'zuruecksetzen', konto: 'konto' }), 'admin');
      expect(zuruecksetzen?.text).toContain('Konto: „Karl“');
      const wiederherstellung = await ereignisMailBauen(abfrager, ereignis('kern.admin-vertretung', { aktion: 'wiederherstellung' }, 'konto'), 'admin');
      expect(wiederherstellung?.betreff).toBe('Zugang eines Betriebs-Admins wurde wiederhergestellt');
      expect(await ereignisMailBauen(abfrager, ereignis('kern.admin-vertretung', { aktion: 'unsinn' }), 'admin')).toBeUndefined();
    });

    it('meldet ein neues Agenten-Token ohne das Token und ohne Link', async () => {
      const mail = await ereignisMailBauen(abfrager, ereignis('kern.agent-token-neu', {}, undefined), 'admin');
      expect(mail?.betreff).toBe('Neues Agenten-Token in Ihrem Cockpit');
      expect(mail?.text).toContain('wurde ein neues Token für die Agenten-API erzeugt');
      expect(mail?.text).not.toContain('http');
    });

    it('baut zu Ereignissen ohne Mail nichts', async () => {
      expect(await ereignisMailBauen(abfrager, ereignis('kern.update-verfuegbar', { ziel: 'abc' }, undefined), 'x')).toBeUndefined();
    });
  });

  it('nennt in der Glocke die Vertretung nach ihrem Ausgang', () => {
    expect(glockenTitel('kern.admin-vertretung', { aktion: 'erteilt' })).toBe('Admin-Vertretung erteilt');
    expect(glockenTitel('kern.admin-vertretung', { aktion: 'beendet' })).toBe('Admin-Vertretung beendet');
    expect(glockenTitel('kern.anmeldung-neu', {})).toBe('Neue Anmeldung');
  });
});
