import { describe, expect, it } from 'vitest';
import { kanalSenden, type GeladenerKanal, type Senden, type Zustellinhalt } from '../src/ereignisse/kanaele.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';

const INHALT: Zustellinhalt = { titel: 'Freigabe wartet', zeile: 'Im Cockpit wartet etwas auf Ihre Aufmerksamkeit.', link: 'https://cockpit.example.org/benachrichtigungen' };
const WEBHOOK = 'https://hooks.slack.com/services/T000/B000/SEHRGEHEIMESTOKEN';
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const SLACK: GeladenerKanal = { id: 1, art: 'slack', name: 'Team', ziel: undefined, geheimnis: WEBHOOK };
const TELEGRAM: GeladenerKanal = { id: 2, art: 'telegram', name: 'Bot', ziel: '-1001234567890', geheimnis: TOKEN };

interface Aufruf {
  readonly url: string;
  readonly init: RequestInit;
}

function fake(antwort: () => Response | Promise<Response>): { senden: Senden; aufrufe: Aufruf[] } {
  const aufrufe: Aufruf[] = [];
  return {
    aufrufe,
    senden: async (url, init) => {
      aufrufe.push({ url, init });
      return antwort();
    },
  };
}

const ok = () => new Response('ok', { status: 200 });

async function fehlerVon(aufruf: Promise<void>): Promise<Error> {
  try {
    await aufruf;
  } catch (fehler) {
    return fehler as Error;
  }
  throw new Error('Es wurde kein Fehler geworfen.');
}

describe('Kanal-Adapter', () => {
  it('Slack: POST an den Webhook mit dem Rumpf { text } aus Titel, Zeile und Link', async () => {
    const { senden, aufrufe } = fake(ok);
    await kanalSenden(SLACK, INHALT, { senden, zeitlimitMs: 1000 });
    expect(aufrufe).toHaveLength(1);
    expect(aufrufe[0]?.url).toBe(WEBHOOK);
    expect(aufrufe[0]?.init.method).toBe('POST');
    expect((aufrufe[0]?.init.headers as Record<string, string>)['content-type']).toBe('application/json');
    const rumpf = JSON.parse(String(aufrufe[0]?.init.body)) as { text: string };
    expect(Object.keys(rumpf)).toEqual(['text']);
    expect(rumpf.text).toContain('Freigabe wartet');
    expect(rumpf.text).toContain(INHALT.zeile);
    expect(rumpf.text).toContain(INHALT.link);
  });

  it('Telegram: POST an api.telegram.org/bot<Token>/sendMessage mit chat_id, text und disable_web_page_preview', async () => {
    const { senden, aufrufe } = fake(ok);
    await kanalSenden(TELEGRAM, INHALT, { senden, zeitlimitMs: 1000 });
    expect(aufrufe[0]?.url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    const rumpf = JSON.parse(String(aufrufe[0]?.init.body)) as Record<string, unknown>;
    expect(rumpf).toEqual({ chat_id: '-1001234567890', text: expect.stringContaining('Freigabe wartet') as string, disable_web_page_preview: true });
    expect(String(rumpf['text'])).toContain(INHALT.link);
  });

  it('Slack: maskiert Steuerzeichen, damit ein Modulname weder @channel ruft noch Links vortäuscht; der Link bleibt (COPI-280)', async () => {
    const { senden, aufrufe } = fake(ok);
    await kanalSenden(SLACK, { titel: '<!channel> & <https://boese.example|Cockpit>', zeile: 'Neu.', link: 'https://cockpit.example.org/benachrichtigungen' }, { senden, zeitlimitMs: 1000 });
    const rumpf = String(aufrufe[0]?.init.body);
    expect((JSON.parse(rumpf) as { text: string }).text).toBe('&lt;!channel&gt; &amp; &lt;https://boese.example|Cockpit&gt;\nNeu.\nhttps://cockpit.example.org/benachrichtigungen');
  });

  it('Mail: schickt Titel, Zeile und Link an die feste Adresse über den Mailversand', async () => {
    const gesendet: Nachricht[] = [];
    const versand: Mailversand = { senden: (nachricht) => (gesendet.push(nachricht), Promise.resolve()) };
    await kanalSenden({ id: 3, art: 'mail', name: 'Team', ziel: 'team@example.org', geheimnis: undefined }, INHALT, { versand, senden: fake(ok).senden, zeitlimitMs: 1000 });
    expect(gesendet).toHaveLength(1);
    expect(gesendet[0]?.an).toBe('team@example.org');
    expect(gesendet[0]?.betreff).toBe('Freigabe wartet');
    expect(gesendet[0]?.text).toContain(INHALT.link);
  });

  it('Mail ohne Mailversand und Slack ohne Geheimnis scheitern mit einem festen Code', async () => {
    const mail = await fehlerVon(kanalSenden({ id: 3, art: 'mail', name: 'Team', ziel: 'team@example.org', geheimnis: undefined }, INHALT, { senden: fake(ok).senden, zeitlimitMs: 1000 }));
    expect(mail.message).toBe('kein-versand');
    const slack = await fehlerVon(kanalSenden({ ...SLACK, geheimnis: undefined }, INHALT, { senden: fake(ok).senden, zeitlimitMs: 1000 }));
    expect(slack.message).toBe('kein-geheimnis');
  });

  it('wirft bei einer Antwort außer 2xx einen Code aus Art und Status, nie den Text der Antwort', async () => {
    const { senden } = fake(() => new Response(`invalid_token ${WEBHOOK}`, { status: 500 }));
    expect((await fehlerVon(kanalSenden(SLACK, INHALT, { senden, zeitlimitMs: 1000 }))).message).toBe('slack-500');
    const { senden: gesperrt } = fake(() => new Response(`{"description":"Unauthorized bot${TOKEN}"}`, { status: 401 }));
    expect((await fehlerVon(kanalSenden(TELEGRAM, INHALT, { senden: gesperrt, zeitlimitMs: 1000 }))).message).toBe('telegram-401');
  });

  it('wirft beim Zeitlimit, auch wenn der Sender das Signal ignoriert', async () => {
    const haengend: Senden = () => new Promise<Response>(() => undefined);
    const fehler = await fehlerVon(kanalSenden(SLACK, INHALT, { senden: haengend, zeitlimitMs: 30 }));
    expect(fehler.message).toBe('zeitlimit');
  });

  it('meldet einen Netzfehler als „netz“, ohne die Meldung des Transports', async () => {
    const kaputt: Senden = () => Promise.reject(new TypeError(`fetch failed: getaddrinfo ENOTFOUND api.telegram.org/bot${TOKEN}`, { cause: new Error(TOKEN) }));
    const fehler = await fehlerVon(kanalSenden(TELEGRAM, INHALT, { senden: kaputt, zeitlimitMs: 1000 }));
    expect(fehler.message).toBe('netz');
  });

  it('Review Focus 5: keine Fehlermeldung, kein Stack, keine Ursache enthält Token oder URL', async () => {
    const faelle: Senden[] = [
      () => Promise.reject(new TypeError(`fetch failed ${TOKEN} ${WEBHOOK}`, { cause: new Error(`${TOKEN} ${WEBHOOK}`) })),
      () => Promise.resolve(new Response(`${TOKEN} ${WEBHOOK}`, { status: 502 })),
      () => new Promise<Response>(() => undefined),
    ];
    for (const senden of faelle) {
      for (const kanal of [SLACK, TELEGRAM]) {
        const fehler = await fehlerVon(kanalSenden(kanal, INHALT, { senden, zeitlimitMs: 30 }));
        const alles = `${fehler.message}\n${fehler.stack ?? ''}\n${JSON.stringify(fehler, Object.getOwnPropertyNames(fehler))}\n${String(fehler.cause ?? '')}`;
        expect(alles).not.toContain(TOKEN);
        expect(alles).not.toContain('SEHRGEHEIMESTOKEN');
        expect(alles).not.toContain('hooks.slack.com');
        expect(alles).not.toContain('api.telegram.org');
        expect(fehler.message).toMatch(/^[a-z0-9-]{1,40}$/);
      }
    }
  });

  it('verweigert einen Slack-Webhook, der nicht auf hooks.slack.com zeigt, ohne etwas zu senden', async () => {
    const { senden, aufrufe } = fake(ok);
    const fehler = await fehlerVon(kanalSenden({ ...SLACK, geheimnis: 'https://intern.example.org/hook' }, INHALT, { senden, zeitlimitMs: 1000 }));
    expect(fehler.message).toBe('kanal-ungueltig');
    expect(aufrufe).toHaveLength(0);
  });
});
