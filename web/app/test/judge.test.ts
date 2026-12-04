// Judge mode (hosted): pre-signed permissions, one per browser session, the real purchase path,
// Stop without a wallet (the owner's pre-signed Stop for that one permission), "Allow this once"
// explained, the pool running low, the upload checks, and the model's spend guard with its
// scripted fallback. The model is a stub; purchases go through the real enforcer code.
import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { mandateId } from '@mandate/receipt';
import { AGENT_MODEL, type CreateMessage } from '../server/agent-llm.js';
import type { EnforcerClient } from '../server/app.js';
import { judgePool, llmLimit, type PoolEntry } from '../server/judge.js';
import { JUDGE_ALLOW_TEXT } from '../src/lib/judge-copy.js';
import { CHAIN_TIME, harness } from './harness.js';

async function judgeHarness(opts: { pool?: number; claimsPerIp?: number } = {}) {
  const ref: { enforcer?: EnforcerClient } = {};
  const logs: string[] = [];
  const pool = judgePool({
    unused: async (e) => {
      const s = await ref.enforcer!.status(e.mandate);
      return s.spent === '0' && s.reserved === '0' && !s.revoked;
    },
    log: (l) => logs.push(l),
  });
  const h = await harness({ hosted: { judge: pool, now: () => CHAIN_TIME, adminToken: 'admin-test', claimsPerIp: opts.claimsPerIp, sampleReceipts: ['ab'.repeat(32)] }, agent: { mode: 'script' } });
  ref.enforcer = h.enforcer;
  const entries: PoolEntry[] = [];
  for (let i = 0; i < (opts.pool ?? 5); i++) entries.push(await h.permissionFor(i.toString(16).padStart(2, '0').repeat(16)));
  pool.add(entries);
  return { ...h, pool, entries, logs };
}

describe('judge mode', () => {
  it('each new browser session claims its own permission; a second Start keeps the same one', async () => {
    const h = await judgeHarness();
    const a = h.browser('198.51.100.1');
    const b = h.browser('198.51.100.2');
    expect((await a.req('/api/judge').then((r) => r.json()))).toMatchObject({ enabled: true, total: 5, left: 5, mine: false, low: false });
    const ra = await a.post('/api/judge/start');
    const rb = await b.post('/api/judge/start');
    expect(ra.status).toBe(200);
    expect(rb.status).toBe(200);
    expect(ra.body.mandateId).not.toBe(rb.body.mandateId);
    expect((await a.post('/api/judge/start')).body.mandateId).toBe(ra.body.mandateId);
    const s = await a.live();
    expect(s.session).toBe('judge');
    expect(s.permission?.mandateId).toBe(ra.body.mandateId);
    expect(s.events[0]).toMatchObject({ kind: 'yes', title: 'Sayso gave your agent a permission' });
    expect((await a.req('/api/judge').then((r) => r.json()))).toMatchObject({ mine: true, left: 3 });
  });

  it('the full judge run: real purchase, over-limit card (no allow without the wallet), Stop stops only this permission', async () => {
    const h = await judgeHarness();
    const judge = h.browser('198.51.100.1');
    const other = h.browser('198.51.100.2');
    await judge.post('/api/judge/start');
    await other.post('/api/judge/start');

    await judge.run();
    let s = await judge.live();
    expect(s.budget!.spent).toBe('30000000');
    expect(s.pending).toMatchObject({ productId: 'barolo' });
    expect(s.lastRun).toMatchObject({ mode: 'script' });
    expect((await h.paid()).map((t) => t.amount)).toEqual([30_000_000n]);

    // "Allow this once" needs the owner's wallet: refused with the plain reason, nothing paid.
    const allow = await judge.post('/api/agent/allow', { signature: { 0: { 0: '00'.repeat(64) } } });
    expect(allow.status).toBe(403);
    expect(allow.body.error).toBe(JUDGE_ALLOW_TEXT);
    expect((await h.paid()).length).toBe(1);
    // "Not this time" works.
    expect((await judge.post('/api/agent/decline')).status).toBe(200);
    expect((await judge.live()).pending).toBeNull();

    // Stop: no signature from the browser; the owner's pre-signed Stop for this permission.
    expect((await judge.post('/api/stop', {})).status).toBe(200);
    s = await judge.live();
    expect(s.budget!.revoked).toBe(true);
    expect((await other.live()).budget!.revoked).toBe(false);

    // The receipt is there for anyone.
    const id = s.events.find((e) => e.kind === 'bought')!.receiptId!;
    expect((await h.browser('192.0.2.9').req(`/api/receipts/${id}`)).status).toBe(200);
  });

  it('runs low: a server log line at 3 left, then "none left" with the sample receipts; used entries are skipped', async () => {
    const h = await judgeHarness({ pool: 5, claimsPerIp: 99 });
    // One entry was already used (money spent), e.g. the claims file was lost: never handed out again.
    const used = h.entries[0]!;
    const owner = h.browser('203.0.113.50');
    await owner.post('/api/permission', { mandate: used.mandate, mandateSignature: used.mandateSignature, identityProof: used.identityProof });
    await owner.run();

    const got: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await h.browser(`198.51.100.${i}`).post('/api/judge/start');
      expect(r.status).toBe(200);
      got.push(String(r.body.mandateId));
    }
    expect(got).not.toContain(mandateId(used.mandate));
    expect(h.logs.filter((l) => /left in the pool/.test(l))).toHaveLength(1);
    expect(h.logs[0]).toMatch(/^\[judge\] [0-3] judge permissions? left in the pool/);

    const late = h.browser('198.51.100.99');
    const info = await late.req('/api/judge').then((r) => r.json());
    expect(info).toMatchObject({ left: 0, low: true, samples: ['ab'.repeat(32)] });
    const none = await late.post('/api/judge/start');
    expect(none.status).toBe(410);
    expect(none.body.error).toMatch(/All judge permissions are in use/);
  });

  it('one network can only start a few judge runs a day', async () => {
    const h = await judgeHarness({ claimsPerIp: 2 });
    expect((await h.browser('198.51.100.7').post('/api/judge/start')).status).toBe(200);
    expect((await h.browser('198.51.100.7').post('/api/judge/start')).status).toBe(200);
    expect((await h.browser('198.51.100.7').post('/api/judge/start')).status).toBe(429);
  });

  it('the pool upload needs the admin token and checks every entry (identity, Stop signature, this enforcer)', async () => {
    const h = await judgeHarness({ pool: 0 });
    const admin = h.browser();
    const fresh = await h.permissionFor('f1'.repeat(16));
    const badStop: PoolEntry = { ...(await h.permissionFor('f2'.repeat(16))) };
    badStop.stopSignature = fresh.stopSignature; // Stop of a different permission
    const otherEnforcer: PoolEntry = await h.permissionFor('f3'.repeat(16));
    otherEnforcer.mandate = { ...otherEnforcer.mandate, enforcer: { ...otherEnforcer.mandate.enforcer, spend_key: '99'.repeat(32) } };

    const noToken = await admin.post('/api/admin/pool', { entries: [fresh] });
    expect(noToken.status).toBe(401);
    const r = await admin.req('/api/admin/pool', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin-test' },
      body: JSON.stringify({ entries: [fresh, badStop, otherEnforcer] }),
    });
    const body = (await r.json()) as { added: number; refused: { why: string }[]; left: number };
    expect(r.status).toBe(200);
    expect(body.added).toBe(1);
    expect(body.left).toBe(1);
    expect(body.refused.map((x) => x.why)).toEqual([
      "the Stop signature isn't the principal's for this permission",
      // The mandate changed after signing, so its signature no longer matches; refused either way.
      expect.stringMatching(/signature|different payment service/),
    ]);
  });
});

// --- the model's spend guard ---

let n = 0;
const msg = (content: unknown[], stop: 'tool_use' | 'end_turn') =>
  ({ id: `msg_${n++}`, type: 'message', role: 'assistant', model: AGENT_MODEL, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }) as unknown as Anthropic.Beta.Messages.BetaMessage;

/** A model that looks and stops without buying. Counts its runs (first calls). */
function quietModel() {
  let runs = 0;
  const create: CreateMessage = async (p) => {
    if (p.messages.length === 1) runs += 1;
    return msg([{ type: 'text', text: 'Nothing for me today.', citations: null }], 'end_turn');
  };
  return { create, runs: () => runs };
}

describe('LLM spend guard and scripted fallback', () => {
  it('three model runs per session, then the fixed script, labelled; real purchases either way', async () => {
    const model = quietModel();
    const h = await harness({ hosted: { llmLimit: llmLimit({ perSession: 3, perDay: 100 }) }, agent: { mode: 'llm', create: model.create } });
    const me = h.browser();
    for (let i = 0; i < 4; i++) {
      const p = await h.permissionFor(`c${i}`.repeat(16));
      await me.post('/api/permission', { mandate: p.mandate, mandateSignature: p.mandateSignature, identityProof: p.identityProof });
      const r = await me.run();
      expect(r.body.mode).toBe(i < 3 ? 'llm' : 'script');
    }
    expect(model.runs()).toBe(3);
    const s = await me.live();
    expect(s.lastRun).toEqual({ mode: 'script', why: 'This session has used its AI runs.' });
    expect(s.events.find((e) => e.kind === 'looking')!.detail).toMatch(/fixed plan \(scripted run\)/);
    // The scripted run bought for real, through the enforcer.
    expect(s.budget!.spent).toBe('30000000');
    expect((await h.paid()).map((t) => t.amount)).toEqual([30_000_000n]);
  });

  it('the daily cap counts every session', async () => {
    const model = quietModel();
    const h = await harness({ hosted: { llmLimit: llmLimit({ perSession: 3, perDay: 2 }) }, agent: { mode: 'llm', create: model.create } });
    const modes: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      const b = h.browser(`198.51.100.${i}`);
      const p = await h.permissionFor(`d${i}`.repeat(16));
      await b.post('/api/permission', { mandate: p.mandate, mandateSignature: p.mandateSignature, identityProof: p.identityProof });
      modes.push((await b.run()).body.mode);
      if (i === 2) expect((await b.live()).lastRun).toEqual({ mode: 'script', why: "Today's AI runs are used up." });
    }
    expect(modes).toEqual(['llm', 'llm', 'script']);
  });

  it('when the model API fails, the agent runs the fixed plan instead, says so, and pays for real', async () => {
    const failing: CreateMessage = async () => { throw Object.assign(new Error('overloaded'), { status: 529, name: 'APIError' }); };
    const h = await harness({ hosted: { llmLimit: llmLimit({ perSession: 3, perDay: 10 }) }, agent: { mode: 'llm', create: failing } });
    const me = h.browser();
    const p = await h.permissionFor('e1'.repeat(16));
    await me.post('/api/permission', { mandate: p.mandate, mandateSignature: p.mandateSignature, identityProof: p.identityProof });
    expect((await me.run()).body.mode).toBe('llm');
    const s = await me.live();
    expect(s.lastRun).toEqual({ mode: 'script', why: "The AI model didn't answer." });
    expect(s.events.map((e) => e.title)).toContain('Your agent switched to its fixed plan');
    expect(s.budget!.spent).toBe('30000000');
    expect(s.pending).toMatchObject({ productId: 'barolo' });
    expect((await h.paid()).map((t) => t.amount)).toEqual([30_000_000n]);
  });
});
