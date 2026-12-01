// @vitest-environment jsdom
// The shop has no button a person presses for the agent. Its checkout shows what the agent is doing,
// driven by the live state: waiting, "Your agent is paying…", then "Paid. Receipt".
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App, AppProvider } from '../src/App.js';
import { BOT_TO_AGENT_MS } from '../src/screens/Shop.js';
import { previewApi } from '../src/lib/preview.js';
import { previewWallet } from '../src/lib/wallet.js';

afterEach(cleanup);

describe('checkout sequence', () => {
  it('the unknown bot is refused first; about 1.5 s later the agent card arrives and its ticks come one by one', async () => {
    window.history.pushState(null, '', '/shop');
    const t0 = Date.now();
    render(<AppProvider api={previewApi({ empty: true })} wallet={previewWallet()}><App /></AppProvider>);
    await screen.findByText("Sorry, we can't sell to you.");
    expect(screen.queryByText('Sayso shopping agent')).toBeNull();
    await screen.findByText('Sayso shopping agent', {}, { timeout: 4000 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(BOT_TO_AGENT_MS - 100);
    const ticks = () => document.querySelectorAll('.rail-card.agent .ticks li').length;
    await waitFor(() => expect(ticks()).toBe(1), { timeout: 2000 });
    await waitFor(() => expect(ticks()).toBe(3), { timeout: 2000 });
  });
});

describe('shop checkout status', () => {
  it('follows the real flow: waiting, paying, paid with a receipt link; no human pay button', async () => {
    window.history.pushState(null, '', '/shop');
    const api = previewApi({ empty: true });
    render(<AppProvider api={api} wallet={previewWallet()}><App /></AppProvider>);
    await screen.findByText('Waiting for the agent to choose.', {}, { timeout: 4000 });
    expect(screen.queryByRole('button', { name: /pays|tries to pay|asks its person/i })).toBeNull();

    let run!: Promise<unknown>;
    act(() => { run = api.buy('rioja'); });
    await screen.findByText('Your agent is paying…', {}, { timeout: 4000 });
    await act(async () => { await run; });
    await waitFor(() => expect(screen.getByRole('link', { name: 'Receipt' }).getAttribute('href')).toMatch(/\/r\/sample/), { timeout: 4000 });
    expect(screen.getByText(/Paid\./)).toBeTruthy();
  });
});
