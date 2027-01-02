// The enforcer refuses to start without a valid MANDATE_PRINCIPAL, before it touches dstack or serves.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkStartupConfig } from '../src/purchase.js';

const PRINCIPAL = '35G83kEaPTNk9DkdkbXtGyRiBvZpxAbqgYSzdLMfJLkKwHU7TE';
const enforcerDir = fileURLToPath(new URL('..', import.meta.url));

function start(env: Record<string, string>) {
  const base: Record<string, string> = { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' };
  // A socket that doesn't exist: if the config check passes, startup fails later on dstack instead.
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: enforcerDir, env: { ...base, DSTACK_SOCKET: '/nonexistent/dstack.sock', PORT: '0', ...env }, encoding: 'utf8', timeout: 60_000,
  });
}

describe('startup config', () => {
  it('checkStartupConfig names a missing or invalid MANDATE_PRINCIPAL, and accepts a valid one', () => {
    expect(checkStartupConfig({})).toMatch(/MANDATE_PRINCIPAL/);
    expect(checkStartupConfig({ MANDATE_PRINCIPAL: '' })).toMatch(/MANDATE_PRINCIPAL/);
    expect(checkStartupConfig({ MANDATE_PRINCIPAL: 'not-an-address' })).toMatch(/MANDATE_PRINCIPAL/);
    expect(checkStartupConfig({ MANDATE_PRINCIPAL: PRINCIPAL })).toBeNull();
  });

  it('main refuses to start (exit 5) without MANDATE_PRINCIPAL, before it contacts dstack', () => {
    const r = start({});
    expect(r.status, r.stderr).toBe(5);
    expect(r.stderr).toMatch(/FATAL: .*MANDATE_PRINCIPAL/);
    expect(r.stdout).not.toMatch(/enforcer started/);
  });

  it('main refuses to start (exit 5) with an invalid MANDATE_PRINCIPAL', () => {
    const r = start({ MANDATE_PRINCIPAL: 'nobody' });
    expect(r.status, r.stderr).toBe(5);
    expect(r.stderr).toMatch(/MANDATE_PRINCIPAL/);
  });

  it('with a valid MANDATE_PRINCIPAL it gets past the config check (and then fails on the missing dstack socket)', () => {
    const r = start({ MANDATE_PRINCIPAL: PRINCIPAL });
    expect(r.status).not.toBe(5);
    expect(r.stderr).not.toMatch(/MANDATE_PRINCIPAL/);
  });
});
