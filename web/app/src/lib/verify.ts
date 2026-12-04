// "Was this allowed?": runs the real verifier (checkReceipt from @mandate/verifier) and groups its
// spec checks into five plain-English rows. Nothing here decides pass or fail on its own: a row is
// green only if every spec check it rests on ran and passed.
import type { SpikeReceipt } from '@mandate/receipt';
import { checkReceipt, type ReceiptVerdict } from '@mandate/verifier/receipt';
import type { IdentityChain } from '@mandate/verifier/identity';
import type { PaymentChain } from '@mandate/verifier/payment';
import type { CheckResult } from '@mandate/verifier/verdict';
import { flipQuoteByte } from '@mandate/verifier/tdx';
import { money } from './money.js';

export type GroupKey = 'adult' | 'agent' | 'shop' | 'limit' | 'sealed';
export type RowState = 'pass' | 'fail' | 'skip';

export interface ProofRow { label: string; value: string; href?: string; warn?: boolean }

export const BASESCAN = 'https://basescan.org';

export interface Row {
  key: GroupKey;
  title: string;
  state: RowState;
  text: string;
  /** Shown under the text when the row passed but a person should know something. */
  note?: string;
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
  agent: ['3'],
  shop: ['4'],
  limit: ['6', '7', '5'],
  sealed: ['8', '9', '10a', '10b', '10c', '10d'],
};
const GROUP_OF: Record<string, GroupKey> = { '3': 'agent', '1': 'adult', '2': 'adult', '2a': 'adult', '2b': 'adult', '2c': 'adult', '2d': 'adult', '4': 'shop', '5': 'limit', '6': 'limit', '7': 'limit', '8': 'sealed', '9': 'sealed', '10': 'sealed', '10a': 'sealed', '10b': 'sealed', '10c': 'sealed', '10d': 'sealed' };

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
  '10a': "The hardware proof isn't signed by genuine Intel hardware.",
  '10b': "The hardware proof wasn't made for this payment.",
  '10c': "The code that paid isn't code the person allowed.",
  '10d': "The code that paid wasn't on its public allowed list at the time.",
};

export const EXPLORER = 'https://testnet.ccdscan.io';
export const txLink = (h: string) => `${EXPLORER}/?dcount=1&dentity=transaction&dhash=${h}`;
export const accountLink = (a: string) => `${EXPLORER}/?dcount=1&dentity=account&daddress=${a}`;

const short = (h: string, n = 10) => (h.length > 2 * n ? `${h.slice(0, n)}…${h.slice(-4)}` : h);
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

function proofs(r: SpikeReceipt, allChecks: CheckResult[], sample: boolean): Record<GroupKey, ProofRow[]> {
  const m = r.mandate;
  const detail = (c: string) => allChecks.find((x) => x.check === c && x.ok)?.detail;
  const facts = provenFacts(allChecks, m);
  const stmt = facts.length ? facts.map((f) => (f.kind === 'age' ? `age ${f.min}+` : `lives in ${f.countries.join('/')}`)).join(', ') : 'not verified';
  const link = (h: string) => (sample ? undefined : txLink(h));
  return {
    adult: [
      { label: 'Proved', value: stmt },
      { label: 'Revealed', value: 'nothing else (no name, no birth date)' },
      { label: 'Proof made for', value: `permission ${short(r.purchase_record.mandate_id)}` },
      { label: 'Belongs to', value: detail('2c')?.replace(/^credential .*? belongs to principal /, '') ?? short(m.principal_account), href: sample ? undefined : accountLink(m.principal_account) },
      ...(sample ? [{ label: 'Zero-knowledge', value: 'SAMPLE: no real proof in preview', warn: true }] : [{ label: 'Zero-knowledge', value: "checked by Sayso's server (web-sdk); what it returned is checked here" }]),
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
    sealed: sealProof(r, allChecks, sample, link),
  };
}

function sealProof(r: SpikeReceipt, all: CheckResult[], sample: boolean, link: (h: string) => string | undefined): ProofRow[] {
  const ok = (c: string) => all.find((x) => x.check === c && x.ok);
  const a = ok('10a');
  const status = a ? (/security status (up to date|out of date)/.exec(a.detail)?.[1] ?? '') : '';
  const compose = /compose hash ([0-9a-f]{64})/.exec(ok('10c')?.detail ?? '')?.[1];
  const app = /app (0x[0-9a-f]{40})/.exec(ok('10d')?.detail ?? '')?.[1];
  const baseBlock = /Base block (\d+)/.exec(ok('10d')?.detail ?? '')?.[1];
  const rows: ProofRow[] = [
    { label: 'Payment', value: short(r.payment.tx), href: link(r.payment.tx) },
    { label: 'Payment key', value: short(r.mandate.enforcer.spend_key) },
    sample
      ? { label: 'Intel signature', value: 'SAMPLE: stand-in, no Intel signature in preview', warn: true }
      : { label: 'Intel signature', value: a ? "verified up to Intel's root certificate" : 'not verified' },
    { label: 'Hardware security', value: status === 'up to date' ? 'up to date' : status === 'out of date' ? `out of date. ${a?.note ?? ''}` : 'not known', warn: status !== 'up to date' },
    { label: 'Made for this payment', value: ok('10b') ? 'yes: it names this purchase, this payment and its key' : 'no' },
    { label: 'Code fingerprint', value: compose ? `${short(compose)} · in your permission's allowed list` : 'not verified' },
  ];
  if (sample) rows.push({ label: 'Public allowed list', value: 'SAMPLE: stand-in for the Base allow-list', warn: true });
  else rows.push({ label: 'Public allowed list', value: baseBlock ? `on the app's list on Base at block ${baseBlock}, the payment's time` : 'not verified', href: app ? `${BASESCAN}/address/${app}#events` : undefined });
  rows.push({ label: 'Checked', value: sample ? 'in your browser, on sample data' : "in your browser, with Intel's data from pccs.phala.network and a public Base node" });
  return rows;
}

type Fact = { kind: 'age'; min: number } | { kind: 'country'; countries: string[] };

/**
 * What the identity proof proved, read from check 2d's verified statements (never from the
 * mandate alone). 2d passes only if the proof shows exactly required_proof, so an age range in
 * the proof is the mandate's min_age; countries come from the proof's own set.
 */
function provenFacts(all: CheckResult[], m: SpikeReceipt['mandate']): Fact[] {
  const d = all.find((c) => c.check === '2d' && c.ok);
  if (!d?.proven) return [];
  const out: Fact[] = [];
  for (const s of d.proven as { type?: string; attributeTag?: string; set?: string[] }[]) {
    if (s.type === 'AttributeInRange' && s.attributeTag === 'dob' && m.required_proof.min_age !== undefined) out.push({ kind: 'age', min: m.required_proof.min_age });
    if (s.type === 'AttributeInSet' && s.attributeTag === 'countryOfResidence' && s.set) out.push({ kind: 'country', countries: s.set });
  }
  return out;
}

function plainText(key: GroupKey, r: SpikeReceipt, all: CheckResult[]): string {
  const m = r.mandate;
  switch (key) {
    case 'adult': {
      const parts = provenFacts(all, m).map((f) => (f.kind === 'age' ? `Over ${f.min}` : `living in ${f.countries.map(country).join(' or ')}`));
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
  // Checks run independently. A real failure is `!ok && !skipped`; `skipped` means an input was
  // missing (another check failed, or the network didn't answer).
  const realFail = (c: CheckResult) => !c.ok && !c.skipped;
  const netDown = all.find((c) => c.error && /fetch|network|unavailable|timeout|deadline|grpc|failed to|not answer/i.test(c.detail));
  if (netDown && !all.some(realFail)) return errorOutcome();
  const unknown = all.find((c) => realFail(c) && !(c.check in GROUP_OF));
  if (unknown && !all.some((c) => realFail(c) && c.check in GROUP_OF)) {
    return { kind: 'changed', headline: 'No. This receipt was changed.', sub: "It isn't a complete Sayso receipt. Do not trust this purchase.", rows: [], verdict: v };
  }
  let pr: Record<GroupKey, ProofRow[]>;
  try {
    pr = proofs(receipt, all, sample);
  } catch {
    pr = { adult: [], agent: [], shop: [], limit: [], sealed: [] };
  }
  const rows: Row[] = (Object.keys(RESTS_ON) as GroupKey[]).map((key) => {
    const failed = all.find((c) => realFail(c) && GROUP_OF[c.check] === key);
    const missing = RESTS_ON[key].map((id) => all.find((c) => c.check === id && c.skipped)).find(Boolean);
    const passed = RESTS_ON[key].every((id) => all.filter((c) => c.check === id).length > 0 && all.filter((c) => c.check === id).every((c) => c.ok));
    let text: string;
    try {
      text = plainText(key, receipt, all);
    } catch {
      text = '';
    }
    if (failed) return { key, title: TITLES[key], state: 'fail', text: FAIL_TEXT[failed.check] ?? failed.detail, proof: pr[key] };
    const note = RESTS_ON[key].map((id) => all.find((c) => c.check === id && c.ok && c.note)?.note).find(Boolean);
    if (passed) return { key, title: TITLES[key], state: 'pass', text, ...(note ? { note } : {}), proof: pr[key] };
    return { key, title: TITLES[key], state: 'skip', text: `Couldn't check: ${plainWhy(missing?.detail)}`, proof: [] };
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

/** The reason a check couldn't run, as one plain sentence. */
function plainWhy(detail: string | undefined): string {
  if (!detail) return 'part of the evidence is missing.';
  const d = detail.replace(/\s*\(.*\)\s*$/, '');
  return /[.!?]$/.test(d) ? d : `${d}.`;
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

/** One changed byte inside the hardware proof (the TDX quote's signed report). */
export function tamperSeal(r: SpikeReceipt): SpikeReceipt {
  const c = structuredClone(r);
  c.attestation.quote = flipQuoteByte(c.attestation.quote);
  return c;
}

/** "Receipt from Cellar & Co, 8 Dec, 21:18" */
export function receiptLabel(r: SpikeReceipt): string {
  const t = new Date(r.attestation_checked_at);
  const day = t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `Receipt from Cellar & Co, ${day}, ${t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}
