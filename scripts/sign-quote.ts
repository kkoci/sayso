// Sign a quote as the SHOP account. The key file is read once to build a signer and is never
// printed, logged or copied. Accepts a browser-wallet / concordium-client account export (JSON with
// accountKeys) or a file holding just the 64-hex-character private key.
//
//   tsx sign-quote.ts --quote q.json --shop <SHOP address> --key-file <path> [--out sig.json]
//
// Signature = Concordium account message signature over the 32 raw bytes of quote_id
// (web-sdk signMessage: SHA-256(account address || 8 zero bytes || message)).
// After signing, the signature is checked against SHOP's on-chain keys (read-only).
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { AccountAddress, buildAccountSigner, buildBasicAccountSigner, parseWallet, signMessage, verifyMessageSignature, type AccountSigner } from '@concordium/web-sdk';
import { idSignMessage, quoteId, validateQuote, type Quote } from '@mandate/receipt';
import { credential0, readJson, writeJson } from './lib.js';

const { values } = parseArgs({ options: { quote: { type: 'string' }, shop: { type: 'string' }, 'key-file': { type: 'string' }, out: { type: 'string' } } });
if (!values.quote || !values.shop || !values['key-file']) throw new Error('usage: --quote q.json --shop <addr> --key-file <path> [--out sig.json]');

const quote = readJson<Quote>(values.quote);
validateQuote(quote);
if (quote.merchant !== values.shop) throw new Error(`quote.merchant is ${quote.merchant}, not ${values.shop}`);

function loadSigner(path: string): AccountSigner {
  const text = readFileSync(path, 'utf8').trim();
  try {
    if (/^[0-9a-fA-F]{64}$/.test(text)) return buildBasicAccountSigner(text.toLowerCase());
    const wallet = parseWallet(text);
    if (wallet.value.address !== values.shop) throw new Error('the key file belongs to a different account');
    return buildAccountSigner(wallet);
  } catch (e) {
    // Never echo file contents; only say what kind of problem it was.
    throw new Error(`could not load a signer from the key file: ${(e as Error).message.replace(/[0-9a-fA-F]{32,}/g, '<redacted>')}`);
  }
}

const signer = loadSigner(values['key-file']);
const qid = quoteId(quote);
const signature = await signMessage(AccountAddress.fromBase58(values.shop), idSignMessage(qid), signer);
const shop = await credential0(values.shop);
const ok = await verifyMessageSignature(idSignMessage(qid), signature, shop.info);
if (!ok) throw new Error("signature does not verify against SHOP's on-chain keys: wrong key file?");
const out = values.out ?? values.quote.replace(/\.json$/, '.sig.json');
writeJson(out, signature);
console.log(`quote_id ${qid} signed by ${values.shop}; verified against on-chain keys at ${shop.block}; signature -> ${out}`);
