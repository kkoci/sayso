// Shapes shared by the app server and the browser.
import type { AccountSignatureMap, Mandate } from '@mandate/receipt';

export interface Product {
  id: string;
  name: string;
  category: string;
  /** Smallest token unit (microCCD), decimal string. */
  price: string;
  /** The shop's own text. */
  description: string;
}

export interface Permission {
  mandate: Mandate;
  mandateId: string;
  mandateSignature: AccountSignatureMap;
  identityProof: unknown;
  /** Unix seconds when the server accepted it (after checking the proof). */
  approvedAt: number;
}

export type FeedKind = 'yes' | 'looking' | 'shop' | 'bought' | 'asked' | 'declined' | 'blocked' | 'stopped' | 'problem';

export interface FeedEvent {
  id: string;
  /** Unix seconds. */
  at: number;
  kind: FeedKind;
  title: string;
  detail: string;
  receiptId?: string;
  /** The product a purchase event is about (bought, asked, blocked). */
  productId?: string;
  /** An attempt over the limit that the enforcer refused: the feed says "Your limit held." */
  held?: true;
}

export interface Escalation {
  productId: string;
  item: string;
  shop: string;
  price: string;
  at: number;
  /** The signed quote the approval must name. */
  quoteId: string;
}

/** What the live screen shows. Money comes from the enforcer; null means "couldn't ask it". */
export interface LiveState {
  permission: null | {
    mandateId: string;
    category: string;
    cap: string;
    expiry: string;
    principal: string;
    approvedAt: number;
  };
  budget: null | { spent: string; reserved: string; revoked: boolean };
  /** Why the budget is null, in plain English. */
  budgetProblem?: string;
  events: FeedEvent[];
  pending: Escalation | null;
  /** The agent has been sent shopping under this permission (it holds it until Stop). */
  agentActive: boolean;
  /** A payment the enforcer is making right now. */
  paying: null | { productId: string; item: string; price: string };
  /** local: the person's own computer; judge: a pool permission (hosted); own: their wallet (hosted). */
  session?: 'local' | 'judge' | 'own';
  /** How the agent's last run thought. */
  lastRun?: AgentRunInfo | null;
}

/** The model, or the fixed script ("scripted run") and why. Both pay through the same real path. */
export interface AgentRunInfo {
  mode: 'llm' | 'script';
  why?: string;
}

/** Judge mode, for the /judge page. */
export interface JudgeInfo {
  enabled: boolean;
  total: number;
  left: number;
  /** Three or fewer left. */
  low: boolean;
  /** This browser session already holds a judge permission. */
  mine: boolean;
  /** Real receipts to look at when the pool is empty (purchase ids). */
  samples: string[];
}

export type GateLineView = { key: 'adult' | 'allowed' | 'name'; ok: boolean; text: string; detail: string };

export interface CheckoutView {
  who: 'unknown' | 'agent';
  ok: boolean;
  /** Plain-English headline for a refusal. */
  refusal?: string;
  lines: GateLineView[];
  product: Product;
}

export interface AppConfig {
  shopName: string;
  shopAccount: string | null;
  spendingAccount: string | null;
  controlAccount: string | null;
  network: string;
  agent: string;
  enforcer: null | { spendKey: string; composeHash: string };
  /** Plain English, when something the app needs is missing. */
  problems: string[];
  shopKeyLoaded: boolean;
  preview: boolean;
  /** Served from a public host (one session per browser), not the person's own computer. */
  hosted?: boolean;
  /** Judge mode is on (/judge). */
  judge?: boolean;
}
