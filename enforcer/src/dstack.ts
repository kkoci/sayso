// Raw client for the dstack guest agent **v1** API (`/v1/*` on the internal unix socket).
// Normative spec: Dstack-TEE/dstack docs/guest-api-v1.md (tag v0.6.4).
//
// - POST with Content-Type: application/json; bytes fields are hex strings in JSON.
// - No SDK: published SDKs (npm @phala/dstack-sdk 0.5.8) are v0-era, and v0 derives different keys.
// - v1 has no Sign and no AttestAppKey. We sign locally and attest our own report_data.
import { request } from 'node:http';

export const DEFAULT_SOCKET = '/var/run/dstack.sock';
export const REPORT_DATA_MAX = 64;

export interface VersionResponse {
  version: string;
  rev: string;
}

export interface InfoResponse {
  app_id: string;
  app_name: string;
  compose_hash: string;
  app_compose: string;
  instance_id: string;
  device_id: string;
  os_image_hash: string;
  mr_aggregated: string;
  vm_config: string;
  key_provider_info: string;
  cloud_vendor: string;
  cloud_product: string;
}

export interface GetKeyResponse {
  /** 32-byte private key / ed25519 seed. Secret. */
  key: Uint8Array;
  public_key: Uint8Array;
  signature_chain: Uint8Array[];
  root_epoch: number;
  app_epoch: number;
}

export interface AttestResponse {
  /** VersionedAttestation, MessagePack V1 schema. */
  attestation: Uint8Array;
}

export class DstackError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = 'DstackError';
  }
}

/** The agent has no /v1 mount: it predates dstack 0.6.0. */
export class AgentTooOldError extends DstackError {}

export interface DstackTransport {
  post(path: string, body: unknown): Promise<{ status: number; body: string }>;
}

export function unixSocketTransport(socketPath = process.env.DSTACK_SOCKET ?? DEFAULT_SOCKET): DstackTransport {
  return {
    post(path, body) {
      const payload = JSON.stringify(body);
      return new Promise((resolve, reject) => {
        const req = request(
          { socketPath, path, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
            res.on('error', reject);
          },
        );
        req.setTimeout(30_000, () => req.destroy(new DstackError(`timeout calling ${path}`)));
        req.on('error', reject);
        req.end(payload);
      });
    },
  };
}

function fromHex(v: unknown, field: string): Uint8Array {
  if (typeof v !== 'string' || !/^(?:[0-9a-fA-F]{2})*$/.test(v)) throw new DstackError(`the agent returned a malformed ${field.replace(/\[\d+\]$/, '[]')}`);
  return Uint8Array.from(Buffer.from(v, 'hex'));
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

export class DstackV1 {
  constructor(private readonly t: DstackTransport = unixSocketTransport()) {}

  /**
   * Errors from here carry a fixed message, the method and the HTTP status only, never any part of
   * the response body: a GetKey body holds the key seed, even when it is truncated or an error.
   */
  private async call(method: string, body: unknown): Promise<Record<string, unknown>> {
    let res: { status: number; body: string };
    try {
      res = await this.t.post(`/v1/${method}`, body);
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      throw new DstackError(`/v1/${method}: the guest agent could not be reached${typeof code === 'string' && /^[A-Z_]+$/.test(code) ? ` (${code})` : ''}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      parsed = undefined;
    }
    const err = (parsed as { error?: unknown } | undefined)?.error;
    if (res.status === 404) {
      if (typeof err === 'string' && err.includes('Service not found')) {
        throw new DstackError(`v1 is mounted but has no method ${method}`, 404);
      }
      throw new AgentTooOldError(
        `dstack guest agent has no /v1 API (HTTP 404 on /v1/${method}). It predates dstack 0.6.0; ` +
          'use an OS image 0.6.3 or newer.',
        404,
      );
    }
    if (res.status !== 200 || typeof parsed !== 'object' || parsed === null) {
      throw new DstackError(`/v1/${method} failed: HTTP ${res.status}, ${res.status === 200 ? 'the response is not a JSON object' : 'error response'}`, res.status);
    }
    return parsed as Record<string, unknown>;
  }

  async version(): Promise<VersionResponse> {
    const r = await this.call('Version', {});
    return { version: str(r.version), rev: str(r.rev) };
  }

  async info(): Promise<InfoResponse> {
    const r = await this.call('Info', {});
    const hex = (k: string) => Buffer.from(fromHex(r[k] ?? '', k)).toString('hex');
    return {
      app_id: hex('app_id'),
      app_name: str(r.app_name),
      compose_hash: hex('compose_hash'),
      app_compose: str(r.app_compose),
      instance_id: hex('instance_id'),
      device_id: hex('device_id'),
      os_image_hash: hex('os_image_hash'),
      mr_aggregated: hex('mr_aggregated'),
      vm_config: str(r.vm_config),
      key_provider_info: str(r.key_provider_info),
      cloud_vendor: str(r.cloud_vendor),
      cloud_product: str(r.cloud_product),
    };
  }

  async getKey(domain: string, algorithm: 'ed25519' | 'secp256k1'): Promise<GetKeyResponse> {
    const r = await this.call('GetKey', { domain, algorithm });
    const chain = r.signature_chain;
    if (!Array.isArray(chain) || chain.length !== 2) throw new DstackError('GetKey: expected a two-link signature_chain');
    // Field errors below name the field, never its value.
    return {
      key: fromHex(r.key, 'key'),
      public_key: fromHex(r.public_key, 'public_key'),
      signature_chain: chain.map((l, i) => fromHex(l, `signature_chain[${i}]`)),
      root_epoch: typeof r.root_epoch === 'number' ? r.root_epoch : 0,
      app_epoch: typeof r.app_epoch === 'number' ? r.app_epoch : 0,
    };
  }

  async attest(reportData: Uint8Array): Promise<AttestResponse> {
    if (reportData.length === 0 || reportData.length > REPORT_DATA_MAX) {
      throw new DstackError(`report_data must be 1..${REPORT_DATA_MAX} bytes, got ${reportData.length}`);
    }
    const r = await this.call('Attest', { report_data: Buffer.from(reportData).toString('hex') });
    return { attestation: fromHex(r.attestation, 'attestation') };
  }
}
