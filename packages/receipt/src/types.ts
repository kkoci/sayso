// Types for every object in docs/spec-v1.2.md.
// Encoding rules (spec "Encoding rules"):
//   hex: lowercase, no 0x; times: RFC 3339 UTC whole seconds; amounts: decimal strings
//   in the token's smallest unit; no floats anywhere.

/** Lowercase hex, no `0x`. */
export type Hex = string;
/** RFC 3339, UTC, whole seconds, e.g. `2026-11-25T14:05:00Z`. */
export type Timestamp = string;
/** Decimal string in the token's smallest unit, e.g. `"30000000"`. */
export type Amount = string;
/** Concordium account address, base58check. */
export type AccountAddress = string;

export interface TokenRef {
  kind: 'CCD' | 'PLT';
  /** Token ID. For CCD use `"CCD"`. */
  id: string;
  decimals: number;
}

export interface RequiredProof {
  min_age?: number;
  country_in?: string[];
}

export interface EnforcerRef {
  /** ed25519 public key on the spending account, 32 bytes hex. */
  spend_key: Hex;
  /** Account that calls reserve, settle, release. */
  control_account: AccountAddress;
  key_version: number;
  /** Compose hashes the human accepts as the enforcer for this mandate. */
  allowed_code: Hex[];
}

/** Spec object 1. Signed by the human. */
export interface Mandate {
  v: 1;
  /** Genesis block hash of the chain. */
  network: Hex;
  /** Mandate contract address, e.g. `"<1234,0>"`. */
  contract: string;
  principal_account: AccountAddress;
  /** Network-qualified agent badge ID. */
  agent: string;
  spending_account: AccountAddress;
  enforcer: EnforcerRef;
  token: TokenRef;
  cap: Amount;
  per_item_cap: Amount;
  merchants: AccountAddress[];
  categories: string[];
  required_proof: RequiredProof;
  not_before: Timestamp;
  expiry: Timestamp;
  exec_window_s: number;
  /** 16 random bytes, hex. */
  nonce: Hex;
}

/** Spec object 3. Signed by the shop account. */
export interface Quote {
  v: 1;
  mandate_id: Hex;
  merchant: AccountAddress;
  pay_to: AccountAddress;
  item: string;
  category: string;
  token: TokenRef;
  amount: Amount;
  issued_at: Timestamp;
  expiry: Timestamp;
  /** 16 random bytes, hex. */
  quote_nonce: Hex;
}

/** Spec object 4. */
export interface PurchaseRecord {
  v: 1;
  mandate_id: Hex;
  quote_id: Hex;
  agent: string;
  token: TokenRef;
  amount: Amount;
  pay_to: AccountAddress;
}

/** Position of a transaction on chain. Block hash + index, because order inside a block matters. */
export interface TxRef {
  tx: Hex;
  block: Hex;
  index: number;
}

export interface AttestationEvidence {
  /** Hex of the dstack `VersionedAttestation` (MessagePack V1) or raw quote. */
  quote: string;
  event_log: string;
  collateral: string;
}

/**
 * Account signature in Concordium's wallet format: credential index -> key index -> signature hex.
 * This is what `signMessage` in the browser wallet and `signMessage` in web-sdk produce.
 */
export type AccountSignatureMap = Record<string, Record<string, Hex>>;

/** The receipt, spec "The receipt". */
export interface Receipt {
  v: 1;
  mandate: Mandate;
  mandate_signature: AccountSignatureMap | string;
  identity_proof: unknown;
  quote: Quote;
  quote_signature: AccountSignatureMap;
  purchase_record: PurchaseRecord;
  reservation: TxRef;
  payment: TxRef;
  /** Base64 bytes of the agent card at reservation. Empty in run 1. */
  agent_card: string;
  attestation: AttestationEvidence;
  attestation_checked_at: Timestamp;
  /**
   * Spec v1.2 (2 Dec addition): the principal's signature over approvalMessage(quote_id, amount),
   * present only when the principal allowed this one purchase over the mandate's limits.
   */
  over_limit_approval?: AccountSignatureMap;
}

/**
 * Run 1 only: there is no mandate contract yet, so the reservation is a `RegisterData`
 * transaction from CONTROL holding `purchase_id || tx_hash` (64 bytes).
 */
export interface SpikeReceipt extends Omit<Receipt, 'reservation' | 'attestation'> {
  reservation: TxRef & { kind: 'register-data-standin' };
  attestation: AttestationEvidence & {
    /** The 64 bytes the enforcer passed to `/v1/Attest`, hex. */
    report_data: Hex;
    spend_key: Hex;
  };
}
