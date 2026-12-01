import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mandateId, requiredStatements, type Mandate } from '@mandate/receipt';
import { checkIdentity, type IdentityChain, type VerifiedRequest } from '../src/identity.js';

const mandate = JSON.parse(readFileSync(new URL('../../fixtures/mandate.example.json', import.meta.url), 'utf8')) as Mandate;
const MID = mandateId(mandate);
const CRED_A = 'a'.repeat(96);
const CRED_B = 'b'.repeat(96);
const PRINCIPAL_B = '3bKuJw3UEZyBRmwYSVfc6U2tV9xXwTW3rRozXvCKsgBfDg1cN5';

function fakeChain(req: Partial<VerifiedRequest> & { throws?: string } = {}): IdentityChain {
  return {
    block: async () => 'f'.repeat(64),
    verifyPresentation: async () => {
      if (req.throws) throw new Error(req.throws);
      return {
        challenge: req.challenge ?? MID,
        credentialStatements: req.credentialStatements ?? [{ id: `did:ccd:testnet:cred:${CRED_A}`, statement: requiredStatements(mandate) }],
      };
    },
    accountOfCredential: async (cred) => (cred === CRED_A ? mandate.principal_account : cred === CRED_B ? PRINCIPAL_B : null),
    // Fake: a "signature" is valid iff it is {0:{0:"good"}} by the principal over mandate_id.
    verifyAccountMessage: async (acct, msg, sig) =>
      acct === mandate.principal_account && Buffer.from(msg).toString('hex') === MID && sig[0]?.[0] === 'good',
  };
}

describe('check-identity', () => {
  it('checks the principal mandate signature when one is given (check 1)', async () => {
    const ok = await checkIdentity(mandate, '{}', fakeChain(), { 0: { 0: 'good' } });
    expect(ok.result).toBe('AUTHORISED');
    expect(ok.checks[0]).toMatchObject({ check: '1', ok: true });
    const bad = await checkIdentity(mandate, '{}', fakeChain(), { 0: { 0: 'bad' } });
    expect(bad).toMatchObject({ result: 'NOT_AUTHORISED', check: '1' });
  });

  it('passes for a proof from the principal on the principal\'s mandate', async () => {
    const v = await checkIdentity(mandate, '{}', fakeChain());
    expect(v.result).toBe('AUTHORISED');
  });

  it('fails 2a when the proof does not verify', async () => {
    const v = await checkIdentity(mandate, '{}', fakeChain({ throws: 'bad proof' }));
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '2a' });
  });

  it('fails 2b on a different challenge', async () => {
    const v = await checkIdentity(mandate, '{}', fakeChain({ challenge: '00'.repeat(32) }));
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '2b' });
  });

  it('fails 2c when the credential belongs to another account (PRINCIPAL_B)', async () => {
    const v = await checkIdentity(mandate, '{}', fakeChain({
      credentialStatements: [{ id: `did:ccd:testnet:cred:${CRED_B}`, statement: requiredStatements(mandate) }],
    }));
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '2c' });
    expect(v.result === 'NOT_AUTHORISED' && v.reason).toContain(PRINCIPAL_B);
  });

  it('fails 2c for an identity-credential proof that is not tied to an account', async () => {
    const v = await checkIdentity(mandate, '{}', fakeChain({
      credentialStatements: [{ id: 'did:ccd:testnet:idcred:' + 'c'.repeat(96), statement: requiredStatements(mandate) }],
    }));
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '2c' });
  });

  it('fails 2d when the proof shows something other than required_proof', async () => {
    const weaker = [{ type: 'AttributeInRange', attributeTag: 'dob', lower: '18000101', upper: '20101126' }];
    const v = await checkIdentity(mandate, '{}', fakeChain({
      credentialStatements: [{ id: `did:ccd:testnet:cred:${CRED_A}`, statement: weaker }],
    }));
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '2d' });
  });
  // Offline coverage of the four run-1 phase-2 checks, one difference at a time.
  const asA = (statement: unknown[], id = `did:ccd:testnet:cred:${CRED_A}`) => fakeChain({ credentialStatements: [{ id, statement }] });
  const [age, country] = requiredStatements(mandate);

  it("2a: a proof that fails cryptographic verification is never read: 2b-2d say they couldn't check", async () => {
    const v = await checkIdentity(mandate, '{"not":"a presentation"}', fakeChain({ throws: 'proof verification failed' }));
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '2a' });
    expect(v.checks.map((c) => [c.check, c.ok, c.skipped ?? false])).toEqual([['2a', false, false], ['2b', false, true], ['2c', false, true], ['2d', false, true]]);
  });

  it('2b: challenge must be exactly mandate_id (case and length included)', async () => {
    for (const challenge of [MID.toUpperCase(), MID.slice(0, 62), MID + '00', mandateId({ ...mandate, nonce: 'ff'.repeat(16) })]) {
      const v = await checkIdentity(mandate, '{}', fakeChain({ challenge }));
      expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '2b' });
    }
  });

  it('2c: credential not on chain, wrong network, or more than one credential', async () => {
    expect(await checkIdentity(mandate, '{}', asA(requiredStatements(mandate), `did:ccd:testnet:cred:${'d'.repeat(96)}`))).toMatchObject({ check: '2c' });
    expect(await checkIdentity(mandate, '{}', asA(requiredStatements(mandate), `did:ccd:mainnet:cred:${CRED_A}`))).toMatchObject({ check: '2c' });
    const two = fakeChain({
      credentialStatements: [
        { id: `did:ccd:testnet:cred:${CRED_A}`, statement: [age] },
        { id: `did:ccd:testnet:cred:${CRED_B}`, statement: [country] },
      ],
    });
    expect(await checkIdentity(mandate, '{}', two)).toMatchObject({ result: 'NOT_AUTHORISED', check: '2c' });
  });

  it('2d: a weaker age proof (16+ instead of 18+) fails, even with the right country', async () => {
    const { ageCutoff } = await import('@mandate/receipt');
    const age16 = { ...age, upper: ageCutoff(mandate.not_before, 16) };
    const v = await checkIdentity(mandate, '{}', asA([age16, country]));
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '2d' });
  });

  it('2d: anything other than exactly required_proof fails', async () => {
    const { ageCutoff } = await import('@mandate/receipt');
    const cases: unknown[][] = [
      [age], // country missing
      [country], // age missing
      [{ ...age, upper: ageCutoff(mandate.not_before, 21) }, country], // stronger age: still not exact
      [{ ...age, upper: ageCutoff('2026-11-19T00:00:00Z', 18) }, country], // cutoff from another date
      [{ ...age, lower: '19000101' }, country],
      [age, { ...country, set: ['GB', 'IE'] }],
      [age, country, { type: 'RevealAttribute', attributeTag: 'nationality' }], // extra statement
      [{ type: 'RevealAttribute', attributeTag: 'dob' }, country],
      [{ ...age, extra: 1 }, country],
    ];
    for (const st of cases) {
      const v = await checkIdentity(mandate, '{}', asA(st));
      expect(v, JSON.stringify(st)).toMatchObject({ result: 'NOT_AUTHORISED', check: '2d' });
    }
  });

  it('2d: key order and set order in the proven statement do not matter', async () => {
    const a = age as { lower: string; upper: string };
    const reordered = [{ upper: a.upper, lower: a.lower, attributeTag: 'dob', type: 'AttributeInRange' }, country];
    expect((await checkIdentity(mandate, '{}', asA(reordered))).result).toBe('AUTHORISED');
  });
});
