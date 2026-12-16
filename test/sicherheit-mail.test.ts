import { describe, expect, it, vi } from 'vitest';
import { sicherheitsMailAnAdmins } from '../src/mail/sicherheit-mail.js';

const INHALT = { betreff: 'b', text: 't', html: 'h' };

describe('sicherheitsMailAnAdmins', () => {
  it('wirft nicht, wenn die Adressen nicht lesbar sind, sondern meldet es', async () => {
    const log = { info: vi.fn(), error: vi.fn() };
    const senden = vi.fn();
    const pool = { query: () => Promise.reject(new Error('Datenbank weg')) };

    await expect(sicherheitsMailAnAdmins({ senden }, pool as never, INHALT, log)).resolves.toBeUndefined();

    expect(senden).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith({ grund: 'Datenbank weg' }, 'Sicherheitsmail: Adressen nicht lesbar');
  });

  it('schickt weiter an die übrigen Adressen, wenn eine scheitert', async () => {
    const senden = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(undefined);
    const pool = { query: () => Promise.resolve({ rows: [{ email: 'a@example.org' }, { email: 'b@example.org' }] }) };

    await sicherheitsMailAnAdmins({ senden }, pool as never, INHALT);

    expect(senden).toHaveBeenCalledTimes(2);
  });
});
