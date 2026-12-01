// check-payment on a fake chain built from real ed25519 signatures and real web-sdk transactions.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as ed from '@noble/ed25519';
import { encode } from '@msgpack/msgpack';
import { describe, expect, it } from 'vitest';
import {
  AccountAddress, AccountTransactionV0, CcdAmount, DataBlob, SequenceNumber, Transaction, TransactionExpiry,
  buildBasicAccountSigner, signMessage, type AccountInfo, type AccountSigner,
} from '@concordium/web-sdk';
import {
  buildPurchaseRecord, encodePurchaseMemo, formatTimestamp, hexToBytes, mandateId, purchaseId, quoteId, reportData,
  idSignMessage, reservationStandinData, toHex, type Mandate, type Quote, type SpikeReceipt,
} from '@mandate/receipt';
import type { ChainPayload, ChainTx } from '../src/blockitems.js';
import { checkPayment, type PaymentChain } from '../src/payment.js';
import { SAMPLE_AGENT_CARD, SAMPLE_BADGE } from '../src/sample.js';

const A = {
  spending: '3Cn4s3SJMEXMTroMva4pEM5WGER1CVKtj1nk6ypKwg7AJV6JqA',
  control: '3LJ1gLe2K1fxnVr66YbkBijJLYGBSp3wmV8VadGzb1TzcXNtAV',
  shop: '3ToxVdqkGnpa78tpGX8g96P6Qr7Mh8mzoxUF4GjfELppvEgeDe',
};
const K = { owner: '01'.repeat(32), spend: '02'.repeat(32), controlOwner: '03'.repeat(32), control: '04'.repeat(32), shop: '05'.repeat(32), principal: '06'.repeat(32), stranger: '07'.repeat(32) };
const pub = async (s: string) => toHex(await ed.getPublicKeyAsync(hexToBytes(s)));
const signerAt = (seed: string, keyIndex: number): AccountSigner => ({
  getSignatureCount: () => 1n,
  sign: async (d) => ({ 0: { [keyIndex]: toHex(await ed.signAsync(new Uint8Array(d), hexToBytes(seed))) } }),
});

function info(address: string, keys: Record<number, string>): AccountInfo {
  return {
    accountAddress: AccountAddress.fromBase58(address),
    accountThreshold: 1,
    accountCredentials: { 0: { v: 0, value: { type: 'normal', contents: { credentialPublicKeys: { threshold: 1, keys: Object.fromEntries(Object.entries(keys).map(([i, k]) => [i, { schemeId: 'Ed25519', verifyKey: k }])) } } } } },
  } as unknown as AccountInfo;
}

async function toChainTx(signable: Transaction.Signable, signer: AccountSigner, index: number, payload: ChainPayload): Promise<ChainTx> {
  const f = await Transaction.signAndFinalize(signable, signer);
  if (f.version !== 0) throw new Error('v0 expected');
  // Chain hash: SHA-256 over the serialized block item (kind byte included).
  const hash = createHash("sha256").update(Transaction.serializeBlockItem(f)).digest("hex");
  return {
    index, blockItemKind: 'accountTransaction', hashFromNode: hash, hashLocal: hash, sender: AccountAddress.toBase58(f.header.sender), nonce: f.header.nonce.value,
    energy: f.header.energyAmount.value, expiry: f.header.expiry.expiryEpochSeconds, signature: f.signature,
    signDigest: AccountTransactionV0.signDigest(f), payload,
  };
}

const T0 = Math.floor(Date.parse('2026-11-25T14:01:00Z') / 1000);
const meta = (sender: string, nonce: bigint, expiry: number) => ({ sender: AccountAddress.fromBase58(sender), nonce: SequenceNumber.create(nonce), expiry: TransactionExpiry.fromEpochSeconds(BigInt(expiry)) });

async function world() {
  const mandate = JSON.parse(readFileSync(new URL('../../fixtures/mandate.example.json', import.meta.url), 'utf8')) as Mandate;
  mandate.spending_account = A.spending;
  mandate.enforcer = { ...mandate.enforcer, control_account: A.control, spend_key: await pub(K.spend) };
  mandate.merchants = [A.shop];
  mandate.agent = SAMPLE_BADGE;
  const mid = mandateId(mandate);
  const mkQuote = (amount: string, nonce: string): Quote => ({
    v: 1, mandate_id: mid, merchant: A.shop, pay_to: A.shop, item: 'Rioja', category: 'wine', token: { kind: 'CCD', id: 'CCD', decimals: 6 },
    amount, issued_at: '2026-11-25T14:00:00Z', expiry: '2026-11-25T14:05:00Z', quote_nonce: nonce,
  });
  const quote = mkQuote('500000', 'aa'.repeat(16));
  const otherQuote = mkQuote('500000', 'bb'.repeat(16));
  const sigOf = (q: Quote) => signMessage(AccountAddress.fromBase58(A.shop), hexToBytes(quoteId(q)), buildBasicAccountSigner(K.shop));
  const record = buildPurchaseRecord(mandate, mid, quote, quoteId(quote));
  const pid = purchaseId(record);
  const memo = encodePurchaseMemo(pid);
  const expiry = T0 + 60;

  const pay = await toChainTx(
    Transaction.transfer({ amount: CcdAmount.fromMicroCcd(500000n), toAddress: AccountAddress.fromBase58(A.shop) }, new DataBlob(new Uint8Array(memo).buffer)).addMetadata(meta(A.spending, 5n, expiry)).build(),
    signerAt(K.spend, 1), 0, { kind: 'transferWithMemo', to: A.shop, microCcd: 500000n, memo },
  );
  const data = reservationStandinData(pid, pay.hashFromNode);
  const res = await toChainTx(
    Transaction.registerData({ data: new DataBlob(new Uint8Array(data).buffer) }).addMetadata(meta(A.control, 9n, expiry)).build(),
    signerAt(K.control, 1), 0, { kind: 'registerData', data },
  );
  // An unrelated transfer the owner makes by hand from SPENDING with the recovery key (key 0).
  const handMade = await toChainTx(
    Transaction.transfer({ amount: CcdAmount.fromMicroCcd(500000n), toAddress: AccountAddress.fromBase58(A.shop) }, new DataBlob(new Uint8Array(memo).buffer)).addMetadata(meta(A.spending, 6n, expiry)).build(),
    signerAt(K.owner, 0), 0, { kind: 'transferWithMemo', to: A.shop, microCcd: 500000n, memo },
  );

  const blocks: Record<string, { height: bigint; time: number; txs: ChainTx[] }> = {
    ['b1'.repeat(32)]: { height: 100n, time: T0 + 2, txs: [res] },
    ['b2'.repeat(32)]: { height: 104n, time: T0 + 10, txs: [pay] },
    ['b3'.repeat(32)]: { height: 120n, time: T0 + 40, txs: [handMade] },
  };
  const keys: Record<string, Record<number, string>> = {
    [A.spending]: { 0: await pub(K.owner), 1: await pub(K.spend) },
    [A.control]: { 0: await pub(K.controlOwner), 1: await pub(K.control) },
    [A.shop]: { 0: await pub(K.shop) },
    [mandate.principal_account]: { 0: await pub(K.principal) },
  };
  const mandateSig = (seed: string) => signMessage(AccountAddress.fromBase58(mandate.principal_account), idSignMessage(mid), buildBasicAccountSigner(seed));
  // A sponsored (accountTransactionV1) payment, as the reader lists it: kind only, not decoded.
  const sponsored: ChainTx = {
    index: 0, blockItemKind: 'accountTransactionV1', hashFromNode: pay.hashFromNode, hashLocal: '', sender: '', nonce: 0n,
    energy: 0n, expiry: 0n, signature: {}, signDigest: new Uint8Array(), payload: { kind: 'other', oneofKind: 'accountTransactionV1' },
  };
  blocks['b4'.repeat(32)] = { height: 104n, time: T0 + 10, txs: [sponsored] };
  const chain: PaymentChain = {
    block: async (h) => ({ hash: h, height: blocks[h]!.height, time: blocks[h]!.time, finalized: true }),
    txAt: async (b, i) => blocks[b]?.txs.find((t) => t.index === i) ?? null,
    finalizedIn: async (tx) => Object.entries(blocks).find(([, b]) => b.txs.some((t) => t.hashFromNode === tx))?.[0] ?? null,
    accountInfo: async (a) => info(a, keys[a]!),
    agentOf: async (_c, t) => (t === '0700000000000000' ? { owner: mandate.principal_account, status: 'Active', revokedAt: null, metadataHash: createHash('sha256').update(SAMPLE_AGENT_CARD).digest('hex'), agentUri: null, registeredAt: null } : null),
  };
  const rd = reportData(pid, pay.hashFromNode, mandate.enforcer.spend_key);
  const fakeQuote = new Uint8Array(1000);
  fakeQuote.set(rd, 568);
  const attestation = toHex(encode({ version: 1, platform: { kind: 'tdx', data: { quote: Array.from(fakeQuote), event_log: '[]' } }, stack: { kind: 'dstack', data: { report_data: Array.from(rd) } } }));
  const receipt: SpikeReceipt = {
    v: 1, mandate, mandate_signature: '', identity_proof: null, quote, quote_signature: await sigOf(quote), purchase_record: record,
    reservation: { kind: 'register-data-standin', tx: res.hashFromNode, block: 'b1'.repeat(32), index: 0 },
    payment: { tx: pay.hashFromNode, block: 'b2'.repeat(32), index: 0 },
    agent_card: Buffer.from(SAMPLE_AGENT_CARD).toString('base64'),
    attestation: { quote: attestation, event_log: '', collateral: '', report_data: toHex(rd), spend_key: mandate.enforcer.spend_key },
    attestation_checked_at: formatTimestamp(T0 + 12),
  };
  return { receipt, chain, otherQuote, sigOf, handMade, keys, mandateSig };
}

describe('check-payment', () => {
  it('accepts the genuine receipt', async () => {
    const { receipt, chain } = await world();
    const v = await checkPayment(receipt, chain);
    expect(v.result, JSON.stringify(v)).toBe('AUTHORISED');
  });

  it('negative 1: same real payment, another validly signed quote swapped in -> check 6', async () => {
    const { receipt, chain, otherQuote, sigOf } = await world();
    const v = await checkPayment({ ...receipt, quote: otherQuote, quote_signature: await sigOf(otherQuote) }, chain);
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '6' });
  });

  it('negative 2: receipt points at an unrelated transfer made by hand with the recovery key -> check 8', async () => {
    const { receipt, chain, handMade } = await world();
    const v = await checkPayment({ ...receipt, payment: { tx: handMade.hashFromNode, block: 'b3'.repeat(32), index: 0 } }, chain);
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '8' });
  });

  it('negative 3: edited amount in the receipt -> check 6', async () => {
    const { receipt, chain } = await world();
    const edited = structuredClone(receipt);
    edited.quote.amount = '400000';
    expect(await checkPayment(edited, chain)).toMatchObject({ result: 'NOT_AUTHORISED', check: '6' });
    const edited2 = structuredClone(receipt);
    edited2.purchase_record.amount = '400000';
    expect(await checkPayment(edited2, chain)).toMatchObject({ result: 'NOT_AUTHORISED', check: '6' });
  });

  it('a payment signed only by the owner key fails check 9 even if everything else matched', async () => {
    const { receipt, chain, keys } = await world();
    // Pretend the enclave key is not on SPENDING: the spend key in the mandate no longer matches any signer.
    keys[A.spending] = { 0: keys[A.spending]![0]!, 1: keys[A.spending]![0]! };
    const v = await checkPayment(receipt, chain);
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '9' });
  });

  it('a mandate signed by the principal passes check 1; signed by another key fails check 1', async () => {
    const { receipt, chain, mandateSig } = await world();
    const good = await checkPayment({ ...receipt, mandate_signature: await mandateSig(K.principal) }, chain);
    expect(good.result, JSON.stringify(good)).toBe('AUTHORISED');
    expect(good.checks.find((c) => c.check === '1')?.detail).toMatch(/signed by the principal/);
    expect(await checkPayment({ ...receipt, mandate_signature: await mandateSig(K.stranger) }, chain)).toMatchObject({ result: 'NOT_AUTHORISED', check: '1' });
    expect(await checkPayment({ ...receipt, mandate_signature: 'junk' }, chain)).toMatchObject({ result: 'NOT_AUTHORISED', check: '1' });
  });

  it('a sponsored (accountTransactionV1) payment is rejected at check 8', async () => {
    const { receipt, chain } = await world();
    const v = await checkPayment({ ...receipt, payment: { tx: receipt.payment.tx, block: 'b4'.repeat(32), index: 0 } }, chain);
    expect(v).toMatchObject({ result: 'NOT_AUTHORISED', check: '8' });
    expect((v as { reason: string }).reason).toMatch(/sponsored/);
  });

  it('attestation over different report data fails check 10', async () => {
    const { receipt, chain } = await world();
    const bad = structuredClone(receipt);
    bad.attestation.quote = toHex(encode({ version: 1, platform: { kind: 'tdx', data: {} }, stack: { kind: 'dstack', data: { report_data: new Uint8Array(64) } } }));
    expect(await checkPayment(bad, chain)).toMatchObject({ result: 'NOT_AUTHORISED', check: '10' });
  });
});
