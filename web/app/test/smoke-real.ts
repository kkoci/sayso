// Smoke test of the real mode (no preview): app server + dev server running, no wallet, enforcer
// possibly down. Every screen must say something plain, never a stack trace.
//   APP_URL=http://127.0.0.1:5174 tsx test/smoke-real.ts [outDir]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { sampleWorld } from '@mandate/verifier/sample';

const BASE = process.env.APP_URL ?? 'http://127.0.0.1:5174';
const OUT = process.argv[2] ?? '.';
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.text().startsWith('[verify]')) console.log('VERDICT', m.text().slice(0, 900)); });
const text = async () => (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 600);

await page.goto(`${BASE}/`);
await page.waitForTimeout(1500);
console.log('PERMISSION:', await text());
await page.getByRole('button', { name: 'Approve in your wallet' }).click();
await page.waitForTimeout(1500);
console.log('APPROVE ->', await page.locator('.status-line').innerText());
await page.screenshot({ path: `${OUT}/real-1.png` });

await page.goto(`${BASE}/live`);
await page.waitForTimeout(1500);
console.log('LIVE:', await text());

await page.goto(`${BASE}/shop`);
await page.waitForTimeout(2500);
console.log('SHOP:', await text());

await page.goto(`${BASE}/r/${'ab'.repeat(32)}`);
await page.waitForTimeout(1500);
console.log('RECEIPT 404:', await text());

// The sample receipt pasted in real mode: the browser asks testnet (grpc-web) for its blocks.
const w = await sampleWorld();
await page.goto(`${BASE}/check`);
await page.locator('#paste').fill(JSON.stringify(w.receipt));
await page.getByRole('button', { name: 'Check' }).click();
await page.waitForSelector('.verdict h1, .verdict [role=alert]', { timeout: 40000 }).catch(() => {});
await page.waitForTimeout(2000);
console.log('SAMPLE vs TESTNET:', await text());
await page.screenshot({ path: `${OUT}/real-check.png`, fullPage: true });

await browser.close();
console.log('PAGE ERRORS:', errors.length ? errors : 'none');
