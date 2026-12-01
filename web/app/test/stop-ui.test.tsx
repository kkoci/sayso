// @vitest-environment jsdom
// Stop in the UI: the button asks the wallet to sign the Stop message for this permission, sends it,
// and the screen goes quiet: no Stop button, a "stopped" card, greyed layout, and the feed says so.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, AppProvider } from '../src/App.js';
import { previewApi } from '../src/lib/preview.js';
import { previewWallet, WalletError } from '../src/lib/wallet.js';

afterEach(cleanup);

function mount(walletOver: Partial<ReturnType<typeof previewWallet>> = {}) {
  window.history.pushState(null, '', '/live');
  const api = previewApi({ empty: true });
  const wallet = { ...previewWallet(), ...walletOver };
  const stop = vi.spyOn(api, 'stop');
  const signStop = vi.spyOn(wallet, 'signStop');
  const utils = render(<AppProvider api={api} wallet={wallet}><App /></AppProvider>);
  return { api, stop, signStop, ...utils };
}

describe('Stop my agent', () => {
  it('signs, stops, and the screen goes quiet', async () => {
    const { stop, signStop, container } = mount();
    const button = await screen.findByRole('button', { name: /stop my agent/i });
    expect(screen.getByText('Takes effect in seconds.')).toBeTruthy();
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(screen.getByText('Your agent is stopped.')).toBeTruthy());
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
