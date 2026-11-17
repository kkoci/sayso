// Call the enforcer's POST /spike/purchase. With --dry-run nothing is sent to the chain.
//
//   ENFORCER_TOKEN=... tsx purchase.ts --enforcer <url> --mandate m.json --quote q.json --sig q.sig.json [--dry-run]
//
// Writes the full response (receipt + timings) to out/phase4/purchase-<purchase_id prefix>.json.
import { parseArgs } from 'node:util';
import { readJson, writeJson } from './lib.js';

const { values } = parseArgs({ options: { enforcer: { type: 'string' }, mandate: { type: 'string' }, quote: { type: 'string' }, sig: { type: 'string' }, 'dry-run': { type: 'boolean', default: false }, out: { type: 'string', default: '../out/phase4' } } });
if (!values.enforcer || !values.mandate || !values.quote || !values.sig) throw new Error('usage: --enforcer <url> --mandate m.json --quote q.json --sig q.sig.json [--dry-run]');
const token = process.env.ENFORCER_TOKEN;
if (!token) throw new Error('set ENFORCER_TOKEN');

const url = new URL('/spike/purchase', values.enforcer);
if (values['dry-run']) url.searchParams.set('dry_run', '1');
const started = Date.now();
const r = await fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body: JSON.stringify({ mandate: readJson(values.mandate), quote: readJson(values.quote), quoteSignature: readJson(values.sig) }),
});
const body = (await r.json()) as { purchase_id?: string; error?: string };
const file = `${values.out}/purchase-${values['dry-run'] ? 'dry-' : ''}${(body.purchase_id ?? 'error').slice(0, 12)}-${started}.json`;
writeJson(file, { http_status: r.status, client_ms: Date.now() - started, ...body });
console.log(`HTTP ${r.status} -> ${file}`);
if (body.error) console.log(`error: ${body.error}`);
