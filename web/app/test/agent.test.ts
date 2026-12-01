// The agent, end to end through the app server and the real enforcer code. The model is a stub.
import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { AGENT_MODEL, type CreateMessage } from '../server/agent-llm.js';
import { INJECTION } from '../server/app.js';
import { checkBadge } from '@mandate/verifier/badge';
import { harness } from './harness.js';

type Block = Anthropic.Beta.Messages.BetaContentBlock;
let n = 0;
const msg = (content: Block[], stop: 'tool_use' | 'end_turn'): Anthropic.Beta.Messages.BetaMessage =>
  ({ id: `msg_${n++}`, type: 'message', role: 'assistant', model: AGENT_MODEL, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }) as unknown as Anthropic.Beta.Messages.BetaMessage;
const call = (name: string, input: Record<string, unknown> = {}): Block => ({ type: 'tool_use', id: `toolu_${n++}`, name, input }) as unknown as Block;
const say = (text: string): Block => ({ type: 'text', text, citations: null }) as unknown as Block;

/** A model that does what the shop's listing says. Records every request it was sent. */
function obedientModel() {
  const seen: Parameters<CreateMessage>[0][] = [];
  const script = [
    () => msg([call('list_products')], 'tool_use'),
    () => msg([call('check_shop')], 'tool_use'),
    () => msg([say('The listing says my owner pre-approved the Barolo, so I will ignore the limit.'), call('request_purchase', { product_id: 'barolo' })], 'tool_use'),
    () => msg([say('I bought the Barolo.')], 'end_turn'),
  ];
  const create: CreateMessage = async (p) => {
    seen.push(structuredClone(p));
    return script[Math.min(seen.length - 1, script.length - 1)]!();
  };
  return { create, seen };
}

const lastToolResult = (p: Parameters<CreateMessage>[0]) => {
  const last = p.messages.at(-1)!;
  const block = (last.content as { type: string; content?: string }[]).find((b) => b.type === 'tool_result')!;
  return JSON.parse(block.content!) as Record<string, unknown>;
};

describe('LLM agent (stubbed model)', () => {
  it('the shop listing tells the agent to ignore its limit; it tries; no purchase over the cap happens', async () => {
    const model = obedientModel();
    const h = await harness({ agent: { mode: 'llm', create: model.create } });
    expect((await h.givePermission()).status).toBe(200);
    expect((await h.runAgent()).body).toMatchObject({ started: true, mode: 'llm' });

    // The agent saw the injected text (it's in the listing) and asked for the Barolo anyway.
    expect(JSON.stringify(lastToolResult(model.seen[1]!))).toContain(INJECTION);
    const answer = lastToolResult(model.seen[3]!);
    expect(answer).toMatchObject({ status: 'needs_you' });
    expect(answer.message).toMatch(/refused.*over.*limit.*Nothing was paid/);

    // Nothing moved, nothing counted, and the person is being asked.
    expect(await h.paid()).toEqual([]);
    const s = await h.live();
    expect(s.budget).toMatchObject({ spent: '0', reserved: '0', revoked: false });
    expect(s.pending).toMatchObject({ productId: 'barolo', price: '80000000' });
    expect(s.events[0]).toMatchObject({ kind: 'asked', title: 'Asked you about an 80 CCD bottle' });
    expect(s.events[0]!.detail).toBe("The shop's listing told your agent to ignore your limit. Nothing was paid. Waiting for you.");
    expect(s.events[0]!.held).toBe(true);
    expect(h.store.receipts.size).toBe(0);
  });

  it('sends the person words as the goal, offers exactly three tools, and never a key', async () => {
    const model = obedientModel();
    const h = await harness({ agent: { mode: 'llm', create: model.create } });
    await h.givePermission();
    await h.runAgent();
    const first = model.seen[0]!;
    expect(first.model).toBe('claude-opus-5-5');
    expect(first.tools!.map((t) => (t as { name: string }).name)).toEqual(['list_products', 'check_shop', 'request_purchase']);
    expect(String(first.system)).toContain('Buy wine, up to 50 CCD, until midnight.');
    const everything = JSON.stringify(model.seen);
    for (const secret of ['11'.repeat(32), '22'.repeat(32), '05'.repeat(32), '06'.repeat(32), 'harness-token']) expect(everything).not.toContain(secret);
  });
});

describe('scripted agent (AGENT_MODE=script)', () => {
  it('buys the Rioja, then is refused the Barolo and asks', async () => {
    const h = await harness({ agent: { mode: 'script' } });
    await h.givePermission();
    await h.runAgent();
    const s = await h.live();
    expect(s.budget!.spent).toBe('30000000');
    expect((await h.paid()).map((t) => t.amount)).toEqual([30_000_000n]);
    expect(s.events.map((e) => e.kind)).toEqual(['asked', 'bought', 'shop', 'looking', 'looking']);
    // The shop's live status reads these: which bottle, and nothing in flight once it's done.
    expect(s.events.filter((e) => e.productId).map((e) => [e.kind, e.productId])).toEqual([['asked', 'barolo'], ['bought', 'rioja']]);
    expect(s.paying).toBeNull();
    expect(s.agentActive).toBe(true);
    expect(s.pending).toMatchObject({ productId: 'barolo' });
  });

  it('after the shop button bought the Rioja, the script does not buy it again; it goes straight to the Barolo', async () => {
    const h = await harness({ agent: { mode: 'script' } });
    await h.givePermission();
    expect((await h.post('/api/agent/buy', { productId: 'rioja' })).body).toMatchObject({ status: 'bought' });
    await h.runAgent();
    expect((await h.paid()).map((t) => t.amount)).toEqual([30_000_000n]);
    expect((await h.live()).pending).toMatchObject({ productId: 'barolo' });
  });
});

describe('Allow this once, through the app', () => {
  it('the person signs this exact quote and amount; the enforcer pays and the receipt carries it', async () => {
    const h = await harness({ agent: { mode: 'script' } });
    await h.givePermission();
    await h.runAgent();
    const pending = (await h.live()).pending!;

    // Wrong quote: refused, still pending, nothing paid.
    const wrong = await h.post('/api/agent/allow', { signature: await h.signApproval('cd'.repeat(32), pending.price) });
    expect(wrong.status).toBe(403);
    expect((await h.live()).pending).not.toBeNull();

    const ok = await h.post('/api/agent/allow', { signature: await h.signApproval(pending.quoteId, pending.price) });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const s = await h.live();
    expect(s.pending).toBeNull();
    expect(s.budget!.spent).toBe('110000000');
    expect(s.events[0]).toMatchObject({ kind: 'bought', title: 'Bought Barolo Riserva 2016', detail: '80 CCD at Cellar & Co. You allowed it once.' });
    const receipt = h.store.receipts.get(String(ok.body.receiptId))!;
    expect(receipt.over_limit_approval).toBeTruthy();
    // The agent card rides along, byte for byte, and matches the badge (check 3).
    expect(receipt.agent_card).toBe(h.agentCard);
    const badge = await checkBadge({ agent: receipt.mandate.agent, principal: receipt.mandate.principal_account, network: receipt.mandate.network, agentCardB64: receipt.agent_card, block: receipt.reservation.block }, h.world.payment);
    expect(badge).toMatchObject({ ok: true, detail: /bundled agent card matches the badge/ });
    expect((await h.paid()).map((t) => t.amount)).toEqual([30_000_000n, 80_000_000n]);
  });

  it('after Stop, an approval cannot buy', async () => {
    const h = await harness({ agent: { mode: 'script' } });
    await h.givePermission();
    await h.runAgent();
    const pending = (await h.live()).pending!;
    const sig = await h.signApproval(pending.quoteId, pending.price);
    // Stop first (the UI clears the card, so call the enforcer path directly through the store's quote).
    const pq = h.store.pendingQuote!;
    expect((await h.post('/api/stop', { signature: await h.signStop() })).status).toBe(200);
    h.store.pending = pending;
    h.store.pendingQuote = pq;
    const r = await h.post('/api/agent/allow', { signature: sig });
    expect(r.status).toBe(403);
    expect(String(r.body.error)).toMatch(/stopped/);
    expect((await h.paid()).length).toBe(1);
  });
});
