// "Was this allowed?": runs the real verifier (checkReceipt from @mandate/verifier) and groups its
// spec checks into five plain-English rows. Nothing here decides pass or fail on its own: a row is
// green only if every spec check it rests on ran and passed.
import type { SpikeReceipt } from '@mandate/receipt';
import { checkReceipt, type ReceiptVerdict } from '@mandate/verifier/receipt';
import type { IdentityChain } from '@mandate/verifier/identity';
import type { PaymentChain } from '@mandate/verifier/payment';
import type { CheckResult } from '@mandate/verifier/verdict';
import { money } from './money.js';

export type GroupKey = 'adult' | 'agent' | 'shop' | 'limit' | 'sealed';
export type RowState = 'pass' | 'fail' | 'skip';

export interface ProofRow { label: string; value: string; href?: string; warn?: boolean }

export interface Row {
  key: GroupKey;
  title: string;
  state: RowState;
  text: string;
  proof: ProofRow[];
}

export interface Outcome {
  kind: 'allowed' | 'changed' | 'not_allowed' | 'error';
  headline: string;
  sub: string;
  rows: Row[];
  verdict?: ReceiptVerdict;
}

/** Which spec checks each row rests on. Check 1 is run in both the identity and payment passes. */
export const RESTS_ON: Record<GroupKey, string[]> = {
  adult: ['1', '2a', '2b', '2c', '2d'],
  agent: ['6', '3'],
  shop: ['4'],
  limit: ['6', '7', '5'],
  sealed: ['8', '9', '10'],
};
const GROUP_OF: Record<string, GroupKey> = { '3': 'agent', '1': 'adult', '2': 'adult', '2a': 'adult', '2b': 'adult', '2c': 'adult', '2d': 'adult', '4': 'shop', '5': 'limit', '6': 'limit', '7': 'limit', '8': 'sealed', '9': 'sealed', '10': 'sealed' };

const TITLES: Record<GroupKey, string> = {
  adult: 'A real adult said yes',
  agent: 'To this agent',
  shop: 'At this shop',
  limit: 'Within the limit',
  sealed: 'Paid by sealed code',
};

const FAIL_TEXT: Record<string, string> = {
  '1': "The permission wasn't signed by the person's own account.",
  '2': 'This receipt has no proof that an adult said yes.',
  '2a': "The age proof doesn't check out.",
  '2b': 'The age proof was made for a different permission.',
  '2c': 'The age proof belongs to someone else.',
  '2d': "The age proof doesn't show what the permission asked for.",
  '3': "This agent isn't registered to the person, its registration was revoked, or its description doesn't match what was registered.",
  '4': "The shop's signature doesn't match. This may not be the shop's price.",
  '5': 'This purchase was outside what the person allowed.',
  '6': "The price on this receipt was changed. It doesn't match what was paid.",
  '7': "There's no matching reservation for this purchase on the network.",
  '8': "The payment on the network doesn't match this receipt.",
  '9': "The payment wasn't signed by the sealed code.",
  '10': 'This receipt was changed after payment. The seal does not match.',
};

export const EXPLORER = 'https://testnet.ccdscan.io';
export const txLink = (h: string) => `${EXPLORER}/?dcount=1&dentity=transaction&dhash=${h}`;
export const accountLink = (a: string) => `${EXPLORER}/?dcount=1&dentity=account&daddress=${a}`;

const short = (h: string, n = 10) => (h.length > 2 * n ? `${h.slice(0, n)}…${h.slice(-4)}` : h);
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

function proofs(r: SpikeReceipt, allChecks: CheckResult[], sample: boolean): Record<GroupKey, ProofRow[]> {
  const m = r.mandate;
  const detail = (c: string) => allChecks.find((x) => x.check === c && x.ok)?.detail;
  const stmt = m.required_proof.min_age !== undefined ? `age ${m.required_proof.min_age}+${m.required_proof.country_in ? `, lives in ${m.required_proof.country_in.join('/')}` : ''}` : `lives in ${m.required_proof.country_in?.join('/')}`;
  const link = (h: string) => (sample ? undefined : txLink(h));
  return {
    adult: [
      { label: 'Proved', value: stmt },
      { label: 'Revealed', value: 'nothing else (no name, no birth date)' },
      { label: 'Proof made for', value: `permission ${short(r.purchase_record.mandate_id)}` },
      { label: 'Belongs to', value: detail('2c')?.replace(/^credential .*? belongs to principal /, '') ?? short(m.principal_account), href: sample ? undefined : accountLink(m.principal_account) },
      ...(sample ? [{ label: 'Zero-knowledge', value: 'SAMPLE: no real proof in preview', warn: true }] : [{ label: 'Zero-knowledge', value: 'checked by the local verify service' }]),
    ],
    agent: [
      { label: 'Agent badge', value: m.agent },
      { label: 'Named in', value: 'the permission and the purchase' },
      { label: 'Registry', value: detail('3') ?? 'checked at the purchase' },
    ],
    shop: [
      { label: 'Shop account', value: short(r.quote.merchant, 8), href: sample ? undefined : accountLink(r.quote.merchant) },
      { label: 'Price signed by', value: "the shop's own key, as on the network" },
      { label: 'Quote', value: short(r.purchase_record.quote_id) },
    ],
    limit: [
      { label: 'This purchase', value: `${money(r.quote.amount)}, ${r.quote.category}` },
      { label: 'Limit', value: `${money(m.cap)}, ${m.categories.join(', ')} only` },
      { label: 'Window', value: `${hhmm(m.not_before)} to ${hhmm(m.expiry)}` },
      { label: 'Reservation', value: short(r.reservation.tx), href: link(r.reservation.tx) },
      ...(r.over_limit_approval ? [{ label: 'Allowed once', value: "signed by the person's account for this quote and amount" }] : []),
    ],
    sealed: [
      { label: 'Payment', value: short(r.payment.tx), href: link(r.payment.tx) },
      { label: 'Sealed code', value: `${short(m.enforcer.allowed_code[0] ?? '')} · on the approved list` },
      { label: 'Payment key', value: short(m.enforcer.spend_key) },
      { label: 'Hardware proof', value: 'made for this payment (Intel signature check not built yet)', warn: true },
    ],
  };
}

function plainText(key: GroupKey, r: SpikeReceipt): string {
  const m = r.mandate;
  switch (key) {
    case 'adult': {
      const parts = [m.required_proof.min_age !== undefined ? `Over ${m.required_proof.min_age}` : null, m.required_proof.country_in ? `living in ${m.required_proof.country_in.map(country).join(' or ')}` : null].filter(Boolean);
      return `${parts.join(' and ')}. Their name was not shared.`;
    }
    case 'agent': return 'Shopping agent, registered to them and active at the time.';
    case 'shop': return 'Cellar & Co, a shop they approved.';
    case 'limit':
      if (r.over_limit_approval) return `Over the limit, you approved it once. ${money(r.quote.amount)} against a ${money(m.cap)} limit.`;
      return `${money(r.quote.amount)} of a ${money(m.cap)} limit. ${cap(m.categories[0] ?? '')} only. Before ${hhmm(m.expiry) === '23:59' ? 'midnight' : hhmm(m.expiry)}.`;
    case 'sealed': return 'The payment key lives in locked hardware the agent cannot touch. It signed this payment and nothing else.';
  }
}
const COUNTRY: Record<string, string> = { GB: 'the UK', US: 'the US', NL: 'the Netherlands' };
const country = (c: string) => COUNTRY[c] ?? new Intl.DisplayNames(['en'], { type: 'region' }).of(c) ?? c;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export async function verify(receipt: SpikeReceipt, chains: { payment: PaymentChain; identity: IdentityChain }, sample = false): Promise<Outcome> {
  let v: ReceiptVerdict;
  try {
    v = await checkReceipt(receipt, chains);
  } catch {
    return errorOutcome();
  }
  const all = [...v.identity.checks, ...v.payment.checks];
  // A thrown error (network, malformed input) shows up as a check id outside the spec's table.
  const unknown = all.find((c) => !c.ok && !(c.check in GROUP_OF));
  const known = all.find((c) => !c.ok && c.check in GROUP_OF);
  if (unknown && !known) {
    if (/fetch|network|unavailable|timeout|deadline|grpc|failed to/i.test(unknown.detail)) return errorOutcome();
    return { kind: 'changed', headline: 'No. This receipt was changed.', sub: "It isn't a complete Sayso receipt. Do not trust this purchase.", rows: [], verdict: v };
  }
  let pr: Record<GroupKey, ProofRow[]>;
  try {
    pr = proofs(receipt, all, sample);
  } catch {
    pr = { adult: [], agent: [], shop: [], limit: [], sealed: [] };
  }
  const rows: Row[] = (Object.keys(RESTS_ON) as GroupKey[]).map((key) => {
    const failed = all.find((c) => !c.ok && GROUP_OF[c.check] === key);
    const passed = RESTS_ON[key].every((id) => all.filter((c) => c.check === id).length > 0 && all.filter((c) => c.check === id).every((c) => c.ok));
    let text: string;
    try {
      text = plainText(key, receipt);
    } catch {
      text = '';
    }
    if (failed) return { key, title: TITLES[key], state: 'fail', text: FAIL_TEXT[failed.check] ?? failed.detail, proof: pr[key] };
    if (passed) return { key, title: TITLES[key], state: 'pass', text, proof: pr[key] };
    return { key, title: TITLES[key], state: 'skip', text: 'Not checked: an earlier check already failed.', proof: [] };
  });
  if (v.result === 'AUTHORISED') {
    return { kind: 'allowed', headline: 'Yes. It was allowed.', sub: 'All five checks passed. Checked just now, on your own device.', rows, verdict: v };
  }
  const n = rows.filter((r) => r.state === 'fail').length;
  const outside = v.check === '5';
  return {
    kind: outside ? 'not_allowed' : 'changed',
    headline: outside ? "No. It wasn't allowed." : 'No. This receipt was changed.',
    sub: `${n === 1 ? 'One check' : `${n} checks`} failed. Do not trust this purchase.`,
    rows,
    verdict: v,
  };
}

function errorOutcome(): Outcome {
  return { kind: 'error', headline: "We couldn't check this receipt.", sub: "The network didn't answer. Nothing is wrong with the receipt yet. Try again.", rows: [] };
}

/** One changed character in the price: 30 becomes 31. */
export function tamperPrice(r: SpikeReceipt): SpikeReceipt {
  const c = structuredClone(r);
  const a = c.quote.amount;
  const i = a.length - 7 >= 0 ? a.length - 7 : 0; // the units digit for 6 decimals
  const d = Number(a[i]);
  c.quote.amount = a.slice(0, i) + String((d + 1) % 10) + a.slice(i + 1);
  return c;
}

/** One changed byte in the seal (the attestation's report data). */
export function tamperSeal(r: SpikeReceipt): SpikeReceipt {
  const c = structuredClone(r);
  const h = c.attestation.report_data;
  c.attestation.report_data = (h[0] === 'f' ? '0' : (parseInt(h[0]!, 16) + 1).toString(16)) + h.slice(1);
  return c;
}

/** "Receipt from Cellar & Co, 8 Dec, 21:18" */
export function receiptLabel(r: SpikeReceipt): string {
  const t = new Date(r.attestation_checked_at);
  const day = t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `Receipt from Cellar & Co, ${day}, ${t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}
