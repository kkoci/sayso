import { describe, expect, it } from 'vitest';
import { badgeId, checkBadge, parseBadgeId, type AgentRecord } from '../src/badge.js';

const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
// Real testnet badge from SPIKES "Spike 4": token 1253 on <12802,0>.
const REAL = 'ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:JyP9YD4TswwGeC8X8An8Z';
const P = '35G83kEaPTNk9DkdkbXtGyRiBvZpxAbqgYSzdLMfJLkKwHU7TE';
const rec = (over: Partial<AgentRecord> = {}): AgentRecord => ({ owner: P, status: 'Active', revokedAt: null, metadataHash: null, agentUri: null, registeredAt: null, ...over });
const chainWith = (r: AgentRecord | null) => ({ agentOf: async () => r });
const base = { agent: REAL, principal: P, network: GENESIS, agentCardB64: '', block: 'b'.repeat(64) };

describe('agent badge (check 3)', () => {
  it('parses and re-encodes the real testnet badge id', () => {
    expect(parseBadgeId(REAL)).toEqual({ chain: GENESIS.slice(0, 32), contract: { index: 12802n, subindex: 0n }, tokenIdHex: 'e504000000000000' });
    expect(badgeId(GENESIS, 1253n)).toBe(REAL);
    expect(parseBadgeId('ccd:testnet:agent-registry:none/run1')).toBeNull();
    expect(parseBadgeId(REAL.slice(0, -1) + 'a')).toBeNull(); // checksum
  });

  it('passes an active badge owned by the principal; fails revoked, someone else’s, missing, other chain', async () => {
    expect((await checkBadge(base, chainWith(rec()))).ok).toBe(true);
    expect(await checkBadge(base, chainWith(rec({ status: 'Revoked', revokedAt: '2026-12-01T00:00:00Z' })))).toMatchObject({ ok: false, reason: /revoked/ });
    expect(await checkBadge(base, chainWith(rec({ owner: '3kjLFEfFtBQo57F2qy9MxQdJ7LjaRC8oVagNDCLhSzbho3PGQW' })))).toMatchObject({ ok: false, reason: /not the permission's principal/ });
    expect(await checkBadge(base, chainWith(null))).toMatchObject({ ok: false, reason: /no such badge/ });
    expect(await checkBadge({ ...base, network: 'ff'.repeat(32) }, chainWith(rec()))).toMatchObject({ ok: false, reason: /different chain/ });
  });

  it('checks a bundled card against the badge hash', async () => {
    const card = btoa('{"name":"Sayso shopper"}');
    const { sha256 } = await import('@noble/hashes/sha2.js');
    const h = Buffer.from(sha256(new TextEncoder().encode('{"name":"Sayso shopper"}'))).toString('hex');
    expect((await checkBadge({ ...base, agentCardB64: card }, chainWith(rec({ metadataHash: h })))).ok).toBe(true);
    expect(await checkBadge({ ...base, agentCardB64: card }, chainWith(rec({ metadataHash: '00'.repeat(32) })))).toMatchObject({ ok: false, reason: /card/ });
  });
});
