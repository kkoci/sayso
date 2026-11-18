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
});
