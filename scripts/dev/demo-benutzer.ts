/**
 * Konten und eine offene Einladung für das Handbuch-Bild der Seite Benutzer (COPI-262). `handbuch-bilder.ts` ruft es auf, weil
 * `vorschau.ts` seine Konten erst beim Start anlegt. Die Konten der Vorschau und der Demo bekommen erfundene Namen, einen zweiten
 * Faktor und eine Anmeldung, sonst stünden alle auf „wird wiederhergestellt“. Ein weiterer Lauf ändert nichts.
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { demoAnfragenZuweisen } from './demo-anfragen.js';

const EMPFANG = 'demo-empfang@demo.invalid';

/** Konto der Vorschau → was auf dem Bild steht. */
const KONTEN: readonly { readonly id: string; readonly name: string; readonly email: string }[] = [
  { id: 'vorschau-betriebs_admin', name: 'Demo Büroleitung', email: 'demo-bueroleitung@demo.invalid' },
  { id: 'vorschau-betreuer', name: 'Demo Geschäftsführung', email: 'demo-geschaeftsfuehrung@demo.invalid' },
  { id: 'vorschau-betrieb_mitarbeiter', name: 'Demo Empfang', email: EMPFANG },
];

const EINGELADEN = 'demo-werkstatt@demo.invalid';

async function anmeldungEintragen(pool: pg.Pool, benutzerId: string, jetzt: Date): Promise<void> {
  await pool.query(
    `INSERT INTO cockpit.protokoll (zeitpunkt, art, akteur, einzelheiten)
     SELECT $2::timestamptz - interval '40 minutes', 'anmeldung_erfolgreich', $1, '{"schritt": "code", "faktor": "totp"}'::jsonb
      WHERE NOT EXISTS (SELECT 1 FROM cockpit.protokoll WHERE art = 'anmeldung_erfolgreich' AND akteur = $1)`,
    [benutzerId, jetzt],
  );
}

export async function demoBenutzerEinspielen(pool: pg.Pool, jetzt: Date): Promise<void> {
  for (const { id, name, email } of KONTEN) {
    await pool.query('UPDATE cockpit."user" SET name = $2, email = $3 WHERE id = $1', [id, name, email]);
  }
  await demoAnfragenZuweisen(pool, EMPFANG);
  const demo = await pool.query<{ id: string }>(
    `UPDATE cockpit."user" SET "twoFactorEnabled" = true, "createdAt" = $1::timestamptz - interval '90 days'
      WHERE email LIKE 'demo-%@demo.invalid' AND geloescht_am IS NULL RETURNING id`,
    [jetzt],
  );
  for (const { id } of demo.rows) {
    await anmeldungEintragen(pool, id, jetzt);
  }
  await pool.query(
    `INSERT INTO cockpit.einladung (email, token_hash, eingeladen_von, erstellt_am, ablauf_am, rolle)
     VALUES ($1, $2, 'vorschau-betriebs_admin', $3, $3::timestamptz + interval '3 hours', 'betrieb_mitarbeiter')
     ON CONFLICT (email) WHERE verbraucht_am IS NULL DO UPDATE SET ablauf_am = excluded.ablauf_am`,
    [EINGELADEN, randomBytes(32).toString('hex'), jetzt],
  );
}
