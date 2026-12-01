// Minimal reader for the dstack v1 `VersionedAttestation` (MessagePack V1 schema):
//   { version, platform: { kind, data: { quote, event_log, ... } }, stack: { kind, data: { report_data, ... } } }
// See Dstack-TEE/dstack docs/guest-api-v1.md "Attestation".
//
// Run 1 only checks that the attestation carries the expected report_data and extracts the
// platform kind. Full verification (TDX quote signature and collateral via Intel PCS/PCCS, RTMR3
// event-log replay to the compose hash, OS image measurement) is a TODO: use `dstack-verifier`
// (Dstack-TEE/dstack, `verifier/`, release verifier-v0.6.5) or its wasm build (verifier-wasm-v0.1.0).
import { Buffer } from 'buffer';
import { decode } from '@msgpack/msgpack';

export interface ParsedAttestation {
  version: number;
  platformKind: string;
  stackKind: string;
  reportData: Uint8Array;
  hasQuote: boolean;
  /** For TDX: report_data as it appears inside the (not yet signature-checked) quote, TD report offset 568. */
  quoteReportData?: Uint8Array;
  hasEventLog: boolean;
}

function bytes(v: unknown): Uint8Array | undefined {
  if (v instanceof Uint8Array) return v;
  if (Array.isArray(v) && v.every((x) => typeof x === 'number')) return Uint8Array.from(v as number[]);
  if (typeof v === 'string' && /^[0-9a-f]*$/i.test(v)) return Uint8Array.from(Buffer.from(v, 'hex'));
  return undefined;
}

export function parseVersionedAttestation(att: Uint8Array): ParsedAttestation {
  if (att.length === 0) throw new Error('empty attestation');
  if (att[0] === 0x00) throw new Error('legacy SCALE (V0) attestation; v1 Attest always returns MessagePack');
  const doc = decode(att) as Record<string, unknown>;
  const platform = doc.platform as { kind?: string; data?: Record<string, unknown> } | undefined;
  const stack = doc.stack as { kind?: string; data?: Record<string, unknown> } | undefined;
  const rd = bytes(stack?.data?.report_data);
  if (!rd) throw new Error('attestation has no stack.data.report_data');
  const quote = bytes(platform?.data?.quote);
  let quoteReportData: Uint8Array | undefined;
  // TDX quote v4: 48-byte header, then the TD report body whose last 64 bytes are REPORTDATA.
  if (quote && quote.length >= 632 && (platform?.kind === 'tdx' || platform?.kind === 'gcp-tdx')) quoteReportData = quote.subarray(568, 632);
  return {
    quoteReportData,
    version: Number(doc.version ?? -1),
    platformKind: String(platform?.kind ?? ''),
    stackKind: String(stack?.kind ?? ''),
    reportData: rd,
    hasQuote: quote !== undefined,
    hasEventLog: platform?.data?.event_log !== undefined,
  };
}
