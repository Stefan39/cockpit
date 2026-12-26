/** Der Browser für die Bilder und die PDFs des Handbuchs. */
import type { Browser } from 'playwright';

/** Der Browser, den `HANDBUCH_BROWSER_PFAD` nennt (Punkt 85); ohne die Variable gibt es keinen Ausweichpfad, auch nicht unter macOS. */
export function browserPfadAus(umgebung: Readonly<Record<string, string | undefined>>): string | undefined {
  const pfad = umgebung.HANDBUCH_BROWSER_PFAD;
  return pfad === undefined || pfad === '' ? undefined : pfad;
}

export async function browserStarten(): Promise<Browser> {
  const { chromium } = await import('playwright');
  const pfad = browserPfadAus(process.env);
  return chromium.launch({ args: ['--lang=de-DE'], ...(pfad === undefined ? {} : { executablePath: pfad }) });
}
