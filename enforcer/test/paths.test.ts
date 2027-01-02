// Every path in the enforcer that can sign or send a transaction, found by reading the source. A new
// call site of a signing or sending primitive fails this test until it is reviewed and listed here,
// and the payment path must check the principal's mandate signature before it signs anything.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SRC = new URL('../src/', import.meta.url);

/** Calls that sign, or lead to signing or sending. Definitions are not calls. */
const PRIMITIVES: [string, RegExp][] = [
  ['accountSignerInternal', /\baccountSignerInternal\(/],
  ['signInternal', /\bsignInternal\(/],
  ['signAndFinalize', /\bsignAndFinalize\(/],
  ['signTransaction', /\bsignTransaction\(/],
  ['finalizeAndHash', /\bfinalizeAndHash\(/],
  ['buildPayment', /\bbuildPayment\(/],
  ['buildRegisterData', /\bbuildRegisterData\(/],
  ['sendTransaction', /\bsendTransaction\(/],
  ['broadcaster.send', /\bbroadcaster\.send\(/],
  ['sendAndCheck', /\bsendAndCheck\(/],
  ['runPurchase', /\brunPurchase\(/],
];
const KEYWORD = '(?!(?:if|for|while|switch|catch|return|await)\\b)';
const DEFINITION = new RegExp(`^\\s*(export\\s+)?(async\\s+)?(function\\s+)?${KEYWORD}\\w+\\s*\\([^)]*\\)\\s*(:\\s*[^{=]+)?\\{\\s*$|^\\s*(export\\s+)?(async\\s+)?function\\s`);
const SCOPE = [
  /\bfunction\s+(\w+)\s*\(/, // function declarations
  /\bapp\.(?:post|get)\('([^']+)'/, // routes
  new RegExp(`^\\s*(?:async\\s+)?${KEYWORD}(\\w+)\\s*\\([^)]*\\)\\s*(?::\\s*[^{=]+)?\\{\\s*$`), // class methods
];

/** "file scope primitive" for every call of a primitive in `source`. */
export function signingSites(file: string, source: string): string[] {
  const lines = source.split('\n');
  const out: string[] = [];
  lines.forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, '');
    if (/^\s*(\*|\/\*)/.test(line)) return;
    for (const [name, re] of PRIMITIVES) {
      if (!re.test(code) || DEFINITION.test(code)) continue;
      let scope = '?';
      for (let j = i; j >= 0 && scope === '?'; j--) {
        for (const s of SCOPE) {
          const m = s.exec(lines[j]!);
          if (m && !(j === i && DEFINITION.test(code))) { scope = m[1]!; break; }
        }
      }
      out.push(`${file} ${scope} ${name}`);
    }
  });
  return out;
}

const files = readdirSync(SRC).filter((f) => f.endsWith('.ts'));
const read = (f: string) => readFileSync(new URL(f, SRC), 'utf8');
const all = () => files.flatMap((f) => signingSites(f, read(f))).sort();

/** Reviewed list. Each payment signature or send goes through runPurchase, after checkPrincipal. */
const KNOWN = [
  // Transaction builders and the one sender (Broadcaster.send), used only by the callers below.
  'concordium.ts finalizeAndHash signAndFinalize',
  'concordium.ts buildPayment finalizeAndHash',
  'concordium.ts buildRegisterData finalizeAndHash',
  'concordium.ts send sendTransaction',
  // The payment path: spend-key transfer and CONTROL reservation, then both sends.
  'purchase.ts runPurchase buildPayment',
  'purchase.ts runPurchase accountSignerInternal',
  'purchase.ts runPurchase buildRegisterData',
  'purchase.ts runPurchase accountSignerInternal',
  'purchase.ts runPurchase sendAndCheck',
  'purchase.ts runPurchase sendAndCheck',
  'purchase.ts sendAndCheck broadcaster.send',
  // Its only caller: the bearer-token purchase route.
  'purchase.ts /spike/purchase runPurchase',
  // Stop: CONTROL records a STOP (RegisterData, no payment), after the pinned principal's Stop signature.
  'purchase.ts /revoke buildRegisterData',
  'purchase.ts /revoke accountSignerInternal',
  'purchase.ts /revoke broadcaster.send',
].sort();

function body(source: string, start: RegExp): string {
  const i = source.search(start);
  if (i < 0) throw new Error(`not found: ${start}`);
  const end = source.indexOf('\n}\n', i);
  const endRoute = source.indexOf('\n  });\n', i);
  return source.slice(i, start.source.includes('app') ? endRoute : end);
}

describe('signing and sending paths', () => {
  it('every call that can sign or send is on the reviewed list (a new path fails here)', () => {
    expect(all()).toEqual(KNOWN);
  });

  it('the checker itself catches a new path that signs a payment', () => {
    const extra = `app.post('/quick-pay', async (c) => {\n  const tx = await buildPayment({ signer: d.keys.spend.accountSignerInternal(1) });\n  await chain.broadcaster.send(tx);\n});\n`;
    const sites = signingSites('purchase.ts', read('purchase.ts') + extra);
    expect(sites).toContain('purchase.ts /quick-pay buildPayment');
    expect(sites.sort()).not.toEqual(KNOWN.filter((k) => k.startsWith('purchase.ts')));
  });

  it('runPurchase checks the principal and the mandate signature before any budget, nonce, signing or sending step', () => {
    const src = body(read('purchase.ts'), /export async function runPurchase\(/);
    const check = src.indexOf('checkPrincipal(');
    expect(check).toBeGreaterThan(0);
    for (const step of ['budget.', 'revocations.', 'nextNonce(', 'buildPayment(', 'buildRegisterData(', 'accountSignerInternal(', 'sendAndCheck(', 'ledger.add(', 'attestPurchase(']) {
      const at = src.indexOf(step);
      if (at >= 0) expect(at, step).toBeGreaterThan(check);
    }
  });

  it('Stop is re-checked right before each send, with no await between the check and the send call', () => {
    const src = body(read('purchase.ts'), /export async function runPurchase\(/);
    for (const what of ['reservation', 'payment']) {
      const send = src.indexOf(`sendAndCheck(chain, ${what},`);
      expect(send, what).toBeGreaterThan(0);
      const check = src.lastIndexOf('if (d.revocations.get(mid)) throw stopped();', send);
      expect(check, what).toBeGreaterThan(0);
      // The await that waits for the send itself (after the call started) is fine.
      const between = src.slice(check, send).replace(/\/\/.*$/gm, '').replace(/await\s*$/, '');
      expect(between, what).not.toMatch(/\bawait\b/);
      // Only one check per send: the previous send comes before this check.
      if (what === 'payment') expect(src.indexOf('sendAndCheck(chain, reservation,')).toBeLessThan(check);
    }
    // The purchase is marked used before the payment send, and nothing is released once attempted.
    const pay = src.indexOf('sendAndCheck(chain, payment,');
    expect(src.lastIndexOf('d.budget.markUsed(pid)', pay)).toBeGreaterThan(src.lastIndexOf('throw stopped();', pay));
    expect(src).toMatch(/if \(!paymentAttempted\) d\.budget\.release\(/);
  });

  it('Revocations.revoke verifies the principal signature before it records a Stop', () => {
    const src = read('policy.ts');
    const fn = src.slice(src.indexOf('async revoke('));
    const verify = fn.indexOf('signedByPrincipal(revokeMessage(mandateId)');
    expect(verify).toBeGreaterThan(0);
    expect(verify).toBeLessThan(fn.indexOf('this.byId.set('));
  });

  it('checkPrincipal refuses before it returns: principal pin, signature present, signature verified', () => {
    const src = body(read('purchase.ts'), /export async function checkPrincipal\(/);
    expect(src).toMatch(/principal_account !== principal/);
    expect(src).toMatch(/signedByPrincipal\(idSignMessage\(mid\)/);
  });

  it('/revoke pins the principal and verifies its Stop signature before CONTROL signs anything', () => {
    const src = body(read('purchase.ts'), /app\.post\('\/revoke'/);
    const sign = src.indexOf('buildRegisterData(');
    expect(src.indexOf('m.principal_account !== principal')).toBeGreaterThan(0);
    expect(src.indexOf('m.principal_account !== principal')).toBeLessThan(sign);
    expect(src.indexOf('revocations.revoke(')).toBeLessThan(sign);
  });

  it('the purchase route requires the bearer token before calling runPurchase', () => {
    const src = body(read('purchase.ts'), /app\.post\('\/spike\/purchase'/);
    expect(src.indexOf('bearerOk(')).toBeGreaterThan(0);
    expect(src.indexOf('bearerOk(')).toBeLessThan(src.indexOf('runPurchase('));
  });
});
