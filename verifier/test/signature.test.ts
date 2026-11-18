// The ID signature form (spec v1.2): signMessage over the 32 raw bytes of the id.
import { describe, expect, it } from 'vitest';
import {
  AccountAddress, buildBasicAccountSigner, deserializeTypeValue, signMessage, verifyMessageSignature, type AccountInfo,
} from '@concordium/web-sdk';
import { ID_SIGN_SCHEMA_BASE64, idSignMessage, walletSignMessageObject } from '@mandate/receipt';
import * as ed from '@noble/ed25519';

const ADDR = '3ToxVdqkGnpa78tpGX8g96P6Qr7Mh8mzoxUF4GjfELppvEgeDe';
const SEED = '05'.repeat(32);
const ID = '523887249da37c8438255b48293b9ed8e2fd3e4ff7e482d2c8d433a4de0bd15f';

async function info(): Promise<AccountInfo> {
  const pk = Buffer.from(await ed.getPublicKeyAsync(Buffer.from(SEED, 'hex'))).toString('hex');
  return {
    accountAddress: AccountAddress.fromBase58(ADDR),
    accountThreshold: 1,
    accountCredentials: { 0: { v: 0, value: { type: 'normal', contents: { credentialPublicKeys: { threshold: 1, keys: { 0: { schemeId: 'Ed25519', verifyKey: pk } } } } } } },
  } as unknown as AccountInfo;
}

describe('id signatures', () => {
  it('the wallet display schema deserialises the data as exactly 32 bytes', () => {
    const o = walletSignMessageObject(ID);
    const ab = (b: Buffer) => new Uint8Array(b).buffer as ArrayBuffer;
    // web-sdk renders a ByteArray value as hex; the wallet shows this to the signer.
    const v = deserializeTypeValue(ab(Buffer.from(o.data, 'hex')), ab(Buffer.from(o.schema, 'base64')));
    expect(v).toBe(ID);
    // Recorded behaviour (SPIKES.md Q9): web-sdk 12.0.2 ignores trailing bytes here, so a display
    // schema alone does not prove the signed data is exactly 32 bytes. Verifiers always check the
    // signature over exactly idSignMessage(id), so extra bytes make the signature fail instead.
    expect(deserializeTypeValue(ab(Buffer.from(o.data + '00', 'hex')), ab(Buffer.from(o.schema, 'base64')))).toBe(ID);
    expect(ID_SIGN_SCHEMA_BASE64).toBe(o.schema);
  });

  it('a signature over the raw 32 bytes verifies; one over the hex text (plain-string wallet call) does not', async () => {
    const signer = buildBasicAccountSigner(SEED);
    const acct = await info();
    const raw = await signMessage(AccountAddress.fromBase58(ADDR), idSignMessage(ID), signer);
    expect(await verifyMessageSignature(idSignMessage(ID), raw, acct)).toBe(true);
    // A wallet asked with signMessage(account, "<hex>") signs the UTF-8 text instead: rejected.
    const text = await signMessage(AccountAddress.fromBase58(ADDR), ID, signer);
    expect(await verifyMessageSignature(idSignMessage(ID), text, acct)).toBe(false);
  });
});
