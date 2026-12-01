// Runs check 10a (Intel quote signature chain + TCB status, @phala/dcap-qvl) inside Chromium, on the
// real Phala Cloud quote in verifier/test/fixtures, with Intel's collateral fetched live from Phala's
// PCCS, as the receipt page does. Then the same with one flipped byte, and the app's allow-list on
// Base (public node, from the browser). Needs `pnpm dev` running.
//   pnpm exec tsx test/browser-seal.ts
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const BASE = process.env.APP_URL ?? 'http://127.0.0.1:5174';
const root = resolve(import.meta.dirname, '../../..').replace(/\\/g, '/');
const browser = await chromium.launch();
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text()); });
await page.goto(`${BASE}/?preview=1`);
// A string, not a function: tsx would add helpers the page doesn't have.
const out = (await page.evaluate(`(async () => {
  const root = ${JSON.stringify(root)};
  const tdx = await import('/@fs/' + root + '/verifier/src/tdx.ts');
  const fx = await (await fetch('/@fs/' + root + '/verifier/test/fixtures/phala-cloud-redpill.json')).json();
  const quote = Uint8Array.from(fx.quote.match(/../g).map((h) => parseInt(h, 16)));
  const good = await tdx.dcapQuoteVerifier()(quote);
  const bad = quote.slice();
  bad[200] ^= 1;
  let flipped = 'passed?!';
  try { await tdx.dcapQuoteVerifier()(bad); } catch (e) { flipped = e.message; }
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const base = await tdx.baseAllowList()('89c51ab856bee41efe78c40309a4deb277a02a0f', 'f7136328f40a78a102ecebf9ccdbfd5cdf7f446fb42ddfe0b41e3dc8ddd7ace1', fx.checked_at_unix);
  return { status: good.status, from: good.collateralFrom, reportDataMatches: hex(good.reportData) === fx.report_data, flipped, base };
})()`)) as { status: string; from: string; reportDataMatches: boolean; flipped: string; base: { allowed: boolean } };
console.log(JSON.stringify(out, null, 1));
await browser.close();
if (out.status !== 'UpToDate' || !out.reportDataMatches || out.flipped === 'passed?!' || !out.base.allowed) process.exit(1);
