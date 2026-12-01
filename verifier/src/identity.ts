// Spec check 2: identity proof verifies, challenge = mandate_id, its credential belongs to
// principal_account on-chain, and it shows exactly required_proof.
import { idSignMessage, mandateId, requiredStatements, validateMandate, type AccountSignatureMap, type Mandate } from '@mandate/receipt';
import { CheckFailed, CheckRunner, verdictOf, type CheckResult, type Verdict } from './verdict.js';
import { networkName } from './network.js';

/** What the cryptographic verification returns: the request the presentation is valid for. */
export interface VerifiedRequest {
  challenge: string;
  credentialStatements: { id: string; statement: unknown[] }[];
}

/** Chain access the identity check needs. Real implementation in identity-chain.ts. */
export interface IdentityChain {
  /** Block to evaluate at. Latest finalized for now (run 1). */
  block(): Promise<string>;
  /** Cryptographically verify the presentation against on-chain commitments at `block`. Throws if invalid. */
  verifyPresentation(presentationJson: string, network: 'Testnet', block: string): Promise<VerifiedRequest>;
  /** Address of the account holding this credential at `block`, or null if none. */
  accountOfCredential(credIdHex: string, block: string): Promise<string | null>;
  /** True if `signature` is a valid signMessage signature by `account`'s keys at `block` over `message`. */
  verifyAccountMessage(account: string, message: Uint8Array, signature: AccountSignatureMap, block: string): Promise<boolean>;
}

const CRED_DID = /^did:ccd:(testnet|mainnet):cred:([0-9a-f]{96})$/;

/** Order-insensitive normalisation of a statement for exact comparison. */
function normaliseStatement(s: unknown): string {
  const o = s as Record<string, unknown>;
  const copy: Record<string, unknown> = { ...o };
  if (Array.isArray(copy.set)) copy.set = [...(copy.set as string[])].sort();
  return JSON.stringify(Object.keys(copy).sort().reduce<Record<string, unknown>>((acc, k) => ((acc[k] = copy[k]), acc), {}));
}

/**
 * `mandateSignature`, when given, is the principal's signMessage signature over the 32 raw bytes of
 * mandate_id (spec v1.2). It is checked as part of check 1 against the principal's keys at the
 * same block. Without it, check 1 covers only the mandate's form.
 */
export async function checkIdentity(mandate: Mandate, presentationJson: string, chain: IdentityChain, mandateSignature?: AccountSignatureMap): Promise<Verdict> {
  try {
    validateMandate(mandate);
  } catch (e) {
    return verdictOf([{ check: '1', ok: false, detail: `mandate is malformed: ${(e as Error).message}` }]);
  }
  const mid = mandateId(mandate);
  const network = networkName(mandate.network);
  const out: CheckResult[] = [];
  let block: string;
  try {
    block = await chain.block();
  } catch (e) {
    return verdictOf([{ check: '2a', ok: false, skipped: true, error: true, detail: (e as Error).message }]);
  }
  const run = async (fn: (r: CheckRunner) => Promise<void>) => {
    const r = new CheckRunner();
    try {
      await fn(r);
    } catch (e) {
      if (!(e instanceof CheckFailed)) r.checks.push({ check: '2a', ok: false, skipped: true, error: true, detail: (e as Error).message });
    }
    out.push(...r.checks);
  };

  // 1 (partial, no on-chain mandate record in run 1). Principal's signature over mandate_id.
  //   Runs on its own: it doesn't depend on the proof.
  if (mandateSignature !== undefined) {
    await run(async (r: CheckRunner) => {
      let ok = false;
      try {
        ok = await chain.verifyAccountMessage(mandate.principal_account, idSignMessage(mid), mandateSignature, block);
      } catch {
        ok = false;
      }
      r.require(ok, '1', "mandate signature does not verify against the principal account's keys");
      r.pass('1', 'mandate signed by the principal account');
    });
  }

  // 2a-2d. 2b, 2c and 2d read what the proof says, so they need 2a (the proof verifies) first.
  await run(async (r: CheckRunner) => {
    let verified: VerifiedRequest;
    try {
      verified = await chain.verifyPresentation(presentationJson, network, block);
    } catch (e) {
      r.checks.push({ check: '2a', ok: false, detail: `identity proof does not verify: ${(e as Error).message}` });
      for (const c of ['2b', '2c', '2d']) r.checks.push({ check: c, ok: false, skipped: true, detail: "the age proof didn't verify, so what it says can't be read" });
      return;
    }
    r.pass('2a', `presentation verifies at block ${block}`);

    // 2b. Challenge = mandate_id.
    r.require(verified.challenge === mid, '2b', `proof was made for a different challenge (${verified.challenge}), not this mandate (${mid})`);
    r.pass('2b', 'challenge equals mandate_id');

    // 2c. Exactly one credential, an account credential, belonging to principal_account at this block.
    r.require(verified.credentialStatements.length === 1, '2c', `expected exactly one credential in the proof, got ${verified.credentialStatements.length}`);
    const cs = verified.credentialStatements[0]!;
    const m = CRED_DID.exec(cs.id);
    r.require(m, '2c', `proof is not made against an account credential (${cs.id}); it cannot be tied to the principal's account`);
    r.require(m[1] === network.toLowerCase(), '2c', `credential is on ${m[1]}, mandate is on ${network.toLowerCase()}`);
    const credId = m[2]!;
    const owner = await chain.accountOfCredential(credId, block);
    r.require(owner !== null, '2c', `credential ${credId.slice(0, 16)}… is not on chain`);
    r.require(owner === mandate.principal_account, '2c', `proof belongs to account ${owner}, not the mandate's principal ${mandate.principal_account}`);
    r.pass('2c', `credential ${credId.slice(0, 16)}… belongs to principal ${owner}`);

    // 2d. Statement is exactly required_proof.
    const want = requiredStatements(mandate).map(normaliseStatement);
    const got = cs.statement.map(normaliseStatement);
    const same = want.length === got.length && want.every((w, i) => w === got[i]);
    r.require(same, '2d', `proof shows ${JSON.stringify(cs.statement)}, but the mandate requires ${JSON.stringify(requiredStatements(mandate))}`);
    r.pass('2d', 'proven statement equals required_proof');
    r.checks[r.checks.length - 1]!.proven = cs.statement;
  });
  return verdictOf(out);
}
