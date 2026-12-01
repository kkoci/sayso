// Screenshot every screen at 1440x900 into docs/screens/, from the preview (sample data, labelled
// on screen). Needs the dev server: pnpm --filter @mandate/app dev
//   pnpm --filter @mandate/app screens
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright';

const BASE = process.env.APP_URL ?? 'http://127.0.0.1:5174';
const OUT = resolve(import.meta.dirname, '../../../docs/screens');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'no-preference' });
const errors: string[] = [];

async function shot(name: string, path: string, prep?: (p: Page) => Promise<void>, fullPage = false) {
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  if (prep) await prep(page);
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
  await page.close();
  console.log(`docs/screens/${name}.png`);
}

await shot('sayso-1-give-permission', '/?preview=1');
await shot('sayso-2-agent-at-work', '/live?preview=1');
await shot('sayso-3-over-limit', '/live?preview=1&pending=1');
await shot('sayso-4-shop', '/shop?preview=1&replay=1', async (p) => { await p.getByText('Paid.').waitFor({ timeout: 15000 }); });
await shot('sayso-5-receipt-allowed', '/r/sample?preview=1', async (p) => {
  await p.getByText('Yes. It was allowed.').waitFor({ timeout: 20000 });
  await p.getByRole('button', { name: 'Show proof' }).last().click();
}, true);
await shot('sayso-6-receipt-forged', '/r/sample?preview=1', async (p) => {
  await p.getByText('Yes. It was allowed.').waitFor({ timeout: 20000 });
  await p.getByRole('button', { name: 'Try to tamper' }).click();
  await p.getByRole('menuitem', { name: /Change the seal/ }).click();
  await p.getByText('No. This receipt was changed.').waitFor({ timeout: 20000 });
}, true);
await shot('sayso-7-tamper-price', '/r/sample?preview=1', async (p) => {
  await p.getByText('Yes. It was allowed.').waitFor({ timeout: 20000 });
  await p.getByRole('button', { name: 'Try to tamper' }).click();
  await p.getByRole('menuitem', { name: /Change the price/ }).click();
  await p.getByText('No. This receipt was changed.').waitFor({ timeout: 20000 });
}, true);
await shot('sayso-8-split', '/live?preview=1&demo=split&replay=1', async (p) => { await p.getByText('Paid.').waitFor({ timeout: 15000 }); });
await shot('sayso-9-live-empty', '/live?preview=1&empty=1');
await shot('sayso-10-receipt-allowed-once', '/r/sample-allowed?preview=1', async (p) => {
  await p.getByText('Yes. It was allowed.').waitFor({ timeout: 20000 });
  await p.getByRole('button', { name: 'Show proof' }).nth(3).click();
}, true);

await shot('sayso-11-stopped', '/live?preview=1', async (p) => {
  await p.getByRole('button', { name: /Stop my agent/ }).click();
  await p.getByText(/^Stopped at /).waitFor({ timeout: 10000 });
});
await shot('sayso-12-shop-paying', '/shop?preview=1&replay=1', async (p) => { await p.getByText('Your agent is paying…').waitFor({ timeout: 15000 }); });

await browser.close();
if (errors.length) {
  console.error('Console errors:\n' + errors.join('\n'));
  process.exitCode = 1;
}
