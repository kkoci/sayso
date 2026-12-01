// SAMPLE DATA. A self-consistent receipt and an in-memory chain, for tests and the app's preview
// mode. Every signature is real ed25519 over real web-sdk transactions, signed with throwaway seeds,
// so the real checks run on it. None of it was ever on any chain, and the zero-knowledge part (2a)
// is not a real proof: the sample identity chain accepts it. The app labels it on screen.
// Browser-safe.
import * as ed from '@noble/ed25519';
import { sha256, sha384 } from '@noble/hashes/sha2.js';
import { encode } from '@msgpack/msgpack';
import {
  AccountAddress, AccountTransactionV0, CcdAmount, DataBlob, SequenceNumber, Transaction, TransactionExpiry,
  buildBasicAccountSigner, signMessage, verifyMessageSignature, type AccountInfo, type AccountSigner,
} from '@concordium/web-sdk';
import {
  approvalMessage, buildPurchaseRecord, encodePurchaseMemo, formatTimestamp, hexToBytes, idSignMessage, mandateId, purchaseId, quoteId,
  reportData, requiredStatements, reservationStandinData, toHex, type Mandate, type Quote, type SpikeReceipt,
} from '@mandate/receipt';
import { badgeId } from './badge.js';
import type { ChainPayload, ChainTx } from './blockitems.js';
import type { IdentityChain } from './identity.js';
import type { PaymentChain } from './payment.js';
import { replayRtmr3, type EventEntry, type SealChain } from './tdx.js';

export const SAMPLE_ACCOUNTS = {
  principal: '35G83kEaPTNk9DkdkbXtGyRiBvZpxAbqgYSzdLMfJLkKwHU7TE',
  spending: '3Cn4s3SJMEXMTroMva4pEM5WGER1CVKtj1nk6ypKwg7AJV6JqA',
  control: '3LJ1gLe2K1fxnVr66YbkBijJLYGBSp3wmV8VadGzb1TzcXNtAV',
  shop: '3ToxVdqkGnpa78tpGX8g96P6Qr7Mh8mzoxUF4GjfELppvEgeDe',
};
const SEEDS = { owner: '01'.repeat(32), spend: '02'.repeat(32), controlOwner: '03'.repeat(32), control: '04'.repeat(32), shop: '05'.repeat(32), principal: '06'.repeat(32) };
const CRED = 'a'.repeat(96);
/** A sample registry badge (token 7 on <12802,0>), owned by the sample principal. */
export const SAMPLE_BADGE = badgeId('4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796', 7n);
/** The sample agent card: its SHA-256 is the sample badge's metadata_hash. */
export const SAMPLE_AGENT_CARD = new TextEncoder().encode(
  JSON.stringify({ type: 'https://eips.ethereum.org/EIP-8004#registration-v1', name: 'Sayso shopping agent (SAMPLE)', version: '1.0.0' }, null, 2) + '\n',
);
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
export const SAMPLE_BLOCKS = { reservation: 'b1'.repeat(32), payment: 'b2'.repeat(32) };

/** The sample enforcer's app (DstackApp) on Base, as its event log names it. */
export const SAMPLE_APP_ID = 'a0'.repeat(20);
export const SAMPLE_COMPOSE = 'c0'.repeat(32);

/** A dstack runtime event with its real v1 digest: SHA-384(type_le || ":" || name || ":" || payload). */
function runtimeEvent(name: string, payload: Uint8Array): EventEntry {
  const enc = new TextEncoder();
  const pre = new Uint8Array([1, 0, 0, 8, ...enc.encode(':'), ...enc.encode(name), ...enc.encode(':'), ...payload]);
  return { imr: 3, eventType: 0x08000001, digest: sha384(pre), event: name, payload };
}

/**
 * SAMPLE stand-in for check 10a (like the identity stand-in for 2a): there is no Intel-signed
 * quote in preview. The fake quote carries SHA-256 of its first 632 bytes at 632..664, and this
 * checks that, so changing one byte still fails. RTMR3 and report data are read from the same
 * offsets as a real TDX v4 quote. 10b, 10c and the event-log replay run for real on it.
 */
export const SAMPLE_SEAL_NOTE = 'SAMPLE: stand-in, no Intel signature in preview';
export function sampleSeal(): SealChain {
  return {
    async verifyQuote(q) {
      if (q.length < 664 || toHex(sha256(q.subarray(0, 632))) !== toHex(q.subarray(632, 664))) throw new Error("the quote's signature doesn't verify (sample check)");
      return { status: 'UpToDate', advisoryIds: [], rtmr3: q.slice(520, 568), reportData: q.slice(568, 632), collateralFrom: SAMPLE_SEAL_NOTE, checkedAt: 0 };
    },
    async composeAllowedAt(app, hash) {
      return { allowed: app === SAMPLE_APP_ID && hash === SAMPLE_COMPOSE, block: 39_000_000, blockTime: 0, where: 'SAMPLE allow-list' };
    },
  };
}

/** A SAMPLE dstack v1 attestation (MessagePack) over `rd`: real event log and RTMR3, fake quote. */
export function sampleAttestation(rd: Uint8Array, composeHash = SAMPLE_COMPOSE, appId = SAMPLE_APP_ID): string {
  const events = [
    runtimeEvent('system-preparing', new Uint8Array()),
    runtimeEvent('app-id', hexToBytes(appId)),
    runtimeEvent('compose-hash', hexToBytes(composeHash)),
    runtimeEvent('system-ready', new Uint8Array()),
  ];
  const fakeQuote = new Uint8Array(1000);
  fakeQuote.set(replayRtmr3(events).rtmr3, 520);
  fakeQuote.set(rd, 568);
  fakeQuote.set(sha256(fakeQuote.subarray(0, 632)), 632);
  const eventLog = events.map((e) => ({ imr: e.imr, event_type: e.eventType, digest: e.digest, event: e.event, event_payload: e.payload }));
  return toHex(encode({ version: 1, platform: { kind: 'tdx', data: { quote: fakeQuote, event_log: eventLog } }, stack: { kind: 'dstack', data: { report_data: rd } } }));
}

const pub = async (s: string) => toHex(await ed.getPublicKeyAsync(hexToBytes(s)));
const signerAt = (seed: string, keyIndex: number): AccountSigner => ({
  getSignatureCount: () => 1n,
  sign: async (d) => ({ 0: { [keyIndex]: toHex(await ed.signAsync(new Uint8Array(d), hexToBytes(seed))) } }),
});

function info(address: string, keys: Record<number, string>): AccountInfo {
  return {
    accountAddress: AccountAddress.fromBase58(address),
    accountThreshold: 1,
    accountCredentials: { 0: { v: 0, value: { type: 'normal', contents: { credId: CRED, credentialPublicKeys: { threshold: 1, keys: Object.fromEntries(Object.entries(keys).map(([i, k]) => [i, { schemeId: 'Ed25519', verifyKey: k }])) } } } } },
  } as unknown as AccountInfo;
}

async function toChainTx(signable: Transaction.Signable, signer: AccountSigner, payload: ChainPayload): Promise<ChainTx> {
  const f = await Transaction.signAndFinalize(signable, signer);
  if (f.version !== 0) throw new Error('v0 expected');
  const hash = toHex(sha256(Transaction.serializeBlockItem(f)));
  return {
    index: 0, blockItemKind: 'accountTransaction', hashFromNode: hash, hashLocal: hash, sender: AccountAddress.toBase58(f.header.sender), nonce: f.header.nonce.value,
    energy: f.header.energyAmount.value, expiry: f.header.expiry.expiryEpochSeconds, signature: f.signature,
    signDigest: AccountTransactionV0.signDigest(f), payload,
  };
}

const meta = (sender: string, nonce: bigint, expiry: number) => ({ sender: AccountAddress.fromBase58(sender), nonce: SequenceNumber.create(nonce), expiry: TransactionExpiry.fromEpochSeconds(BigInt(expiry)) });
const iso = (t: number) => formatTimestamp(t);

export interface SampleWorld {
  receipt: SpikeReceipt;
  payment: PaymentChain;
  identity: IdentityChain;
}

/**
 * A 30 CCD Rioja purchase under a 50 CCD wine permission, paid at 21:18 UTC on 8 Dec 2026.
 * `{ overLimit: true }`: an 80 CCD Barolo instead, with the principal's "Allow this once" approval
 * (`approve: false` leaves the approval out).
 */
export async function sampleWorld(opts: { overLimit?: boolean; approve?: boolean } = {}): Promise<SampleWorld> {
  const amount = opts.overLimit ? 80_000_000n : 30_000_000n;
  const item = opts.overLimit ? 'Barolo Riserva 2016, 75cl' : 'Rioja Reserva 2019, 75cl';
  const day = Date.parse('2026-12-08T00:00:00Z') / 1000;
  const yes = day + 21 * 3600 + 8 * 60;
  const T0 = day + 21 * 3600 + 18 * 60;
  const mandate: Mandate = {
    v: 1,
    network: '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796',
    contract: '<0,0>',
    principal_account: SAMPLE_ACCOUNTS.principal,
    agent: SAMPLE_BADGE,
    spending_account: SAMPLE_ACCOUNTS.spending,
    enforcer: { spend_key: await pub(SEEDS.spend), control_account: SAMPLE_ACCOUNTS.control, key_version: 1, allowed_code: [SAMPLE_COMPOSE] },
    token: { kind: 'CCD', id: 'CCD', decimals: 6 },
    cap: '50000000',
    per_item_cap: '50000000',
    merchants: [SAMPLE_ACCOUNTS.shop],
    categories: ['wine'],
    required_proof: { min_age: 18, country_in: ['GB'] },
    not_before: iso(yes),
    expiry: iso(day + 86400 - 1),
    exec_window_s: 60,
    nonce: '5a'.repeat(16),
  };
  const mid = mandateId(mandate);
  const quote: Quote = {
    v: 1, mandate_id: mid, merchant: SAMPLE_ACCOUNTS.shop, pay_to: SAMPLE_ACCOUNTS.shop, item, category: 'wine',
    token: { kind: 'CCD', id: 'CCD', decimals: 6 }, amount: amount.toString(), issued_at: iso(T0 - 50), expiry: iso(T0 + 250), quote_nonce: 'aa'.repeat(16),
  };
  const qid = quoteId(quote);
  const record = buildPurchaseRecord(mandate, mid, quote, qid);
  const pid = purchaseId(record);
  const memo = encodePurchaseMemo(pid);
  const expiry = T0 + 50; // <= reservation block time + exec_window_s
  const pay = await toChainTx(
    Transaction.transfer({ amount: CcdAmount.fromMicroCcd(amount), toAddress: AccountAddress.fromBase58(SAMPLE_ACCOUNTS.shop) }, new DataBlob(new Uint8Array(memo).buffer)).addMetadata(meta(SAMPLE_ACCOUNTS.spending, 5n, expiry)).build(),
    signerAt(SEEDS.spend, 1), { kind: 'transferWithMemo', to: SAMPLE_ACCOUNTS.shop, microCcd: amount, memo },
  );
  const data = reservationStandinData(pid, pay.hashFromNode);
  const res = await toChainTx(
    Transaction.registerData({ data: new DataBlob(new Uint8Array(data).buffer) }).addMetadata(meta(SAMPLE_ACCOUNTS.control, 9n, expiry)).build(),
    signerAt(SEEDS.control, 1), { kind: 'registerData', data },
  );
  const blocks: Record<string, { height: bigint; time: number; txs: ChainTx[] }> = {
    [SAMPLE_BLOCKS.reservation]: { height: 100n, time: T0 - 6, txs: [res] },
    [SAMPLE_BLOCKS.payment]: { height: 104n, time: T0, txs: [pay] },
  };
  const keys: Record<string, Record<number, string>> = {
    [SAMPLE_ACCOUNTS.spending]: { 0: await pub(SEEDS.owner), 1: await pub(SEEDS.spend) },
    [SAMPLE_ACCOUNTS.control]: { 0: await pub(SEEDS.controlOwner), 1: await pub(SEEDS.control) },
    [SAMPLE_ACCOUNTS.shop]: { 0: await pub(SEEDS.shop) },
    [SAMPLE_ACCOUNTS.principal]: { 0: await pub(SEEDS.principal) },
  };
  const accountInfo = async (a: string) => info(a, keys[a]!);
  const payment: PaymentChain = {
    block: async (h) => {
      const b = blocks[h];
      if (!b) throw new Error('block not found');
      return { hash: h, height: b.height, time: b.time, finalized: true };
    },
    txAt: async (b, i) => blocks[b]?.txs.find((t) => t.index === i) ?? null,
    finalizedIn: async (tx) => Object.entries(blocks).find(([, b]) => b.txs.some((t) => t.hashFromNode === tx))?.[0] ?? null,
    accountInfo,
    agentOf: async (c, tokenIdHex) =>
      c.index === 12802n && tokenIdHex === '0700000000000000'
        ? { owner: SAMPLE_ACCOUNTS.principal, status: 'Active', revokedAt: null, metadataHash: toHex(sha256(SAMPLE_AGENT_CARD)), agentUri: 'https://example.invalid/sample-agent-card.json', registeredAt: '2026-12-08T20:00:00Z' }
        : null,
    seal: sampleSeal(),
  };
  const identityProof = {
    sample: true,
    note: 'SAMPLE: not a real zero-knowledge proof. The sample identity chain stands in for check 2a.',
    challenge: mid,
    credential: `did:ccd:testnet:cred:${CRED}`,
  };
  const identity: IdentityChain = {
    block: async () => SAMPLE_BLOCKS.payment,
    // Stand-in for check 2a only: it echoes what the sample "proof" claims. 2b, 2c, 2d run for real on it.
    verifyPresentation: async (json) => {
      const p = JSON.parse(json) as typeof identityProof;
      return { challenge: p.challenge, credentialStatements: [{ id: p.credential, statement: requiredStatements(mandate) }] };
    },
    accountOfCredential: async (cred) => (cred === CRED ? SAMPLE_ACCOUNTS.principal : null),
    verifyAccountMessage: async (acct, msg, sig) => verifyMessageSignature(msg, sig, await accountInfo(acct)),
  };
  const rd = reportData(pid, pay.hashFromNode, mandate.enforcer.spend_key);
  const attestation = sampleAttestation(rd);
  const receipt: SpikeReceipt = {
    v: 1,
    mandate,
    mandate_signature: await signMessage(AccountAddress.fromBase58(SAMPLE_ACCOUNTS.principal), idSignMessage(mid), buildBasicAccountSigner(SEEDS.principal)),
    identity_proof: identityProof,
    quote,
    quote_signature: await signMessage(AccountAddress.fromBase58(SAMPLE_ACCOUNTS.shop), idSignMessage(qid), buildBasicAccountSigner(SEEDS.shop)),
    purchase_record: record,
    reservation: { kind: 'register-data-standin', tx: res.hashFromNode, block: SAMPLE_BLOCKS.reservation, index: 0 },
    payment: { tx: pay.hashFromNode, block: SAMPLE_BLOCKS.payment, index: 0 },
    agent_card: b64(SAMPLE_AGENT_CARD),
    attestation: { quote: attestation, event_log: '', collateral: '', report_data: toHex(rd), spend_key: mandate.enforcer.spend_key },
    attestation_checked_at: iso(T0 + 2),
    ...(opts.overLimit && opts.approve !== false
      ? { over_limit_approval: await signMessage(AccountAddress.fromBase58(SAMPLE_ACCOUNTS.principal), approvalMessage(qid, quote.amount), buildBasicAccountSigner(SEEDS.principal)) }
      : {}),
  };
  return { receipt, payment, identity };
}
