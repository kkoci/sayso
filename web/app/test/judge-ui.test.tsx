// @vitest-environment jsdom
// Judge mode in the browser: a short intro, then the normal screens with no wallet anywhere. Stop
// sends no signature (the server holds the owner's pre-signed Stop); "Allow this once" explains why
// it needs the owner's wallet; the pool running low is said plainly, with the sample receipts.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, AppProvider } from '../src/App.js';
import { JUDGE_ALLOW_TEXT, JUDGE_INTRO } from '../src/lib/judge-copy.js';
import { previewApi } from '../src/lib/preview.js';
import { previewWallet, type Wallet } from '../src/lib/wallet.js';

afterEach(cleanup);

/** A wallet that fails the test if judge mode touches it. */
function noWallet(): Wallet {
  const boom = async () => { throw new Error('judge mode must not use a wallet'); };
  return { peek: async () => null, connect: boom, signMandate: boom, prove: boom, signStop: boom, signApproval: boom };
}

function mount(path: string, opts: Parameters<typeof previewApi>[0], wallet: Wallet = noWallet()) {
  window.history.pushState(null, '', path);
  const api = previewApi(opts);
  render(<AppProvider api={api} wallet={wallet}><App /></AppProvider>);
  return api;
}

describe('/judge', () => {
  it('two sentences, no jargon, and a Start button; a link for your own wallet', async () => {
    mount('/judge', { empty: true });
    for (const s of JUDGE_INTRO) await screen.findByText(s);
    expect(JUDGE_INTRO).toHaveLength(2);
    for (const word of ['mandate', 'enforcer', 'TEE', 'attestation', 'zero-knowledge', 'CIS-2']) {
      expect(JUDGE_INTRO.join(' ').toLowerCase()).not.toContain(word.toLowerCase());
    }
    expect(await screen.findByRole('button', { name: 'Start' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Give your own permission' }).getAttribute('href')).toBe('/');
    expect(screen.queryByText(/left/)).toBeNull();
  });

  it('when the pool runs low it says so, with the sample receipts', async () => {
    mount('/judge', { empty: true, poolLeft: 2 });
    await screen.findByText('Only 2 judge runs are left. If they run out, the receipts below still work.');
    expect(screen.getByRole('link', { name: 'Sample receipt' })).toBeTruthy();
  });

  it('when the pool is empty: no Start, a plain sentence and the receipts', async () => {
    mount('/judge', { empty: true, poolLeft: 0 });
    await screen.findByText('All judge runs have been used. You can still open real receipts and try to tamper with them.');
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Sample receipt' })).toBeTruthy();
  });
});

describe('judge session on the live screen', () => {
  it('shows "Judge mode", and Stop sends no signature and opens no wallet', async () => {
    const api = mount('/live', { judge: true });
    const stop = vi.spyOn(api, 'stop');
    await screen.findByText('Judge mode: no wallet needed');
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /stop my agent/i })); });
    await waitFor(() => expect(stop).toHaveBeenCalledWith(null));
    await screen.findByText(/Your agent can't buy anything\./);
    expect(screen.getByRole('link', { name: 'Back to the start' })).toBeTruthy();
  });

  it('"Allow this once" explains it needs the owner\'s wallet; "Not this time" works', async () => {
    const api = mount('/live', { judge: true, pending: true });
    const allow = vi.spyOn(api, 'allow');
    fireEvent.click(await screen.findByRole('button', { name: 'Allow this once' }));
    await screen.findByText(JUDGE_ALLOW_TEXT);
    expect(allow).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Not this time' })); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a scripted run is labelled', async () => {
    mount('/live', { judge: true });
    const label = await screen.findByText('scripted run');
    expect(label.getAttribute('title')).toBe('Preview.');
  });
});

describe('own wallet session', () => {
  it('Stop still asks the wallet', async () => {
    const wallet = previewWallet();
    const signStop = vi.spyOn(wallet, 'signStop');
    mount('/live', {}, wallet);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /stop my agent/i })); });
    await waitFor(() => expect(signStop).toHaveBeenCalled());
  });
});

describe('bring your own wallet', () => {
  it('the permission page, hosted with judge mode on, says it needs the wallet and links to /judge', async () => {
    window.history.pushState(null, '', '/');
    const api = previewApi({ empty: true });
    api.config = async () => ({ shopName: 'Cellar & Co', shopAccount: null, spendingAccount: null, controlAccount: null, network: '', agent: '', enforcer: null, problems: [], shopKeyLoaded: false, preview: true, hosted: true, judge: true });
    render(<AppProvider api={api} wallet={previewWallet()}><App /></AppProvider>);
    await screen.findByText(/needs the Concordium Browser Wallet on Testnet/);
    expect(screen.getByRole('link', { name: 'Try it as a judge' }).getAttribute('href')).toBe('/judge');
  });
});
