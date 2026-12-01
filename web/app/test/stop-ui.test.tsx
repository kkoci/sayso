// @vitest-environment jsdom
// The live screen's one primary action follows the agent's state: "Send my agent shopping" before it
// starts, "Stop my agent" while it holds the permission, and after Stop a quiet screen with one line.
// Stop asks the wallet to sign the Stop message for this permission and sends it.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, AppProvider } from '../src/App.js';
import { previewApi } from '../src/lib/preview.js';
import { previewWallet, WalletError } from '../src/lib/wallet.js';

afterEach(cleanup);

function mount(walletOver: Partial<ReturnType<typeof previewWallet>> = {}, empty = false) {
  window.history.pushState(null, '', '/live');
  const api = previewApi({ empty });
  const wallet = { ...previewWallet(), ...walletOver };
  const stop = vi.spyOn(api, 'stop');
  const signStop = vi.spyOn(wallet, 'signStop');
  const utils = render(<AppProvider api={api} wallet={wallet}><App /></AppProvider>);
  return { api, stop, signStop, ...utils };
}

describe('primary action', () => {
  it('before the agent starts: only "Send my agent shopping"; once sent, only "Stop my agent"', async () => {
    mount({}, true);
    const send = await screen.findByRole('button', { name: 'Send my agent shopping' });
    expect(screen.queryByRole('button', { name: /stop my agent/i })).toBeNull();
    await act(async () => { fireEvent.click(send); });
    await screen.findByRole('button', { name: /stop my agent/i });
    expect(screen.queryByRole('button', { name: 'Send my agent shopping' })).toBeNull();
  });
});

describe('amounts', () => {
  it('the big number carries its unit; the small text is "of 50 spent"', async () => {
    const { container } = mount();
    await screen.findByText('of 50 spent');
    expect(container.querySelector('.budget .big')!.textContent).toBe('30 CCD');
  });
});

describe('the refused over-limit attempt', () => {
  it('has the green shield and "Your limit held." on its own line; it is the only bold text in the feed', async () => {
    const { container } = mount();
    const held = await screen.findByText('Your limit held.');
    const li = held.closest('li')!;
    expect(li.classList.contains('held')).toBe(true);
    expect(li.querySelector('.t svg.held-icon')).not.toBeNull();
    expect(container.querySelectorAll('.feed .held-line').length).toBe(1);
  });
});

describe('Stop my agent', () => {
  it('signs, stops, and the screen goes quiet', async () => {
    const { stop, signStop, container } = mount();
    const button = await screen.findByRole('button', { name: /stop my agent/i });
    expect(screen.getByText('Takes effect in seconds.')).toBeTruthy();
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(screen.getByText(/^Stopped at \d\d:\d\d\. Your agent can't buy anything\.$/)).toBeTruthy());
    expect(screen.getByRole('link', { name: 'Give new permission' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send my agent shopping' })).toBeNull();
    expect(signStop).toHaveBeenCalledWith('preview', '00'.repeat(32));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /stop my agent/i })).toBeNull();
    expect(container.querySelector('main.live.stopped')).not.toBeNull();
    expect(screen.getByText('You stopped your agent')).toBeTruthy();
  });

  it('if the wallet says no, nothing is stopped and it says so plainly', async () => {
    const { stop } = mount({ signStop: async () => { throw new WalletError('You said no in the wallet. Nothing was changed.'); } });
    const button = await screen.findByRole('button', { name: /stop my agent/i });
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(screen.getByText('You said no in the wallet. Nothing was changed.')).toBeTruthy());
    expect(stop).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /stop my agent/i })).toBeTruthy();
  });
});
