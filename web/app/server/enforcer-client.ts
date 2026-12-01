// The app server's client for the enforcer (HTTP), and how its refusals are said in plain English.
// The technical reason goes to the server log only.
import type { AccountSignatureMap, Mandate, SpikeReceipt } from '@mandate/receipt';
import { PlainError, type EnforcerClient } from './app.js';

export type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export function plain(status: number, error: string): PlainError {
  console.error(`[app-server] enforcer ${status}: ${error}`);
  if (/revoked/.test(error)) return new PlainError(403, 'Blocked. You stopped your agent.', 'stopped');
  if (/over the mandate cap|per-item cap/.test(error)) return new PlainError(422, 'That is over your limit. Nothing was paid.', 'over_limit');
  if (/approval/.test(error)) return new PlainError(403, "Your wallet's approval didn't match this exact price. Nothing was paid.", 'bad_approval');
  if (/already paid/.test(error)) return new PlainError(409, 'That was already paid once. Nothing more was paid.', 'replay');
  if (status === 503) return new PlainError(503, 'The payment service is still catching up with the network. Try again in a minute.', 'busy');
  if (status === 409) return new PlainError(409, 'Your agent is still paying for something else. Try again in a minute.', 'busy');
  if (/broadcast disabled/.test(error)) return new PlainError(403, "Payments are switched off on this computer's payment service. Nothing was paid.", 'off');
  if (/quote expired/.test(error)) return new PlainError(422, "The shop's price ran out. Nothing was paid. Ask your agent again.", 'expired');
  if (/expired/.test(error)) return new PlainError(422, 'Your permission has run out. Nothing was paid.', 'expired');
  if (/different spend key|compose hash|different spending|different control/.test(error)) return new PlainError(422, 'Your permission was made for a different payment service. Give permission again.', 'wrong_service');
  return new PlainError(502, 'The payment service said no. Nothing was paid.');
}

export function enforcerClient(fetcher: Fetcher, token: string | undefined): EnforcerClient {
  const call = async (path: string, init?: RequestInit) => {
    const r = await fetcher(path, init);
    const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: r.status, body };
  };
  const json = (body: unknown, auth = false): RequestInit => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(auth && token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return {
    async keys() {
      const { status, body } = await call('/keys');
      if (status !== 200) throw new Error(`keys ${status}`);
      const b = body as { spend: { public_key: string }; compose_hash: string };
      return { spendKey: b.spend.public_key, composeHash: b.compose_hash };
    },
    async status(mandate: Mandate) {
      const { status, body } = await call('/mandates/status', json({ mandate }));
      if (status !== 200) throw new Error(`status ${status}: ${String(body.error ?? '')}`);
      return { spent: String(body.spent), reserved: String(body.reserved), revoked: body.revoked !== null };
    },
    async revoke(mandate: Mandate, signature: AccountSignatureMap) {
      const { status, body } = await call('/revoke', json({ mandate, signature }));
      if (status === 403) throw new PlainError(403, "Your wallet's signature didn't match this permission. Your agent is not stopped yet.");
      if (status !== 200) throw plain(status, String(body.error));
    },
    async purchase(payload: unknown) {
      if (!token) throw new PlainError(503, "This computer's payment service isn't set up for purchases yet. Nothing was paid.");
      const { status, body } = await call('/spike/purchase', json(payload, true));
      if (status !== 200) throw plain(status, String(body.error));
      return body as unknown as { receipt: SpikeReceipt; purchase_id: string };
    },
  };
}
