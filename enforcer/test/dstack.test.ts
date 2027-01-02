// dstack errors never carry any part of a GetKey response: a fixed message only, through to main's fatal log.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DstackV1, type DstackTransport } from '../src/dstack.js';
import { deriveKeys } from '../src/keys.js';

const SEED = '5eed'.repeat(16); // 64 hex characters
const PRINCIPAL = '35G83kEaPTNk9DkdkbXtGyRiBvZpxAbqgYSzdLMfJLkKwHU7TE';
const INFO = { app_id: 'aa'.repeat(20), app_name: 'x', compose_hash: 'cc'.repeat(32), os_image_hash: 'dd'.repeat(32), instance_id: '', device_id: '', mr_aggregated: 'ee'.repeat(32), app_compose: '{}', vm_config: '{}', key_provider_info: '', cloud_vendor: '', cloud_product: '' };

/** No 8-character piece of the seed, and no long hex run at all. */
function expectNoSeed(text: string) {
  for (let i = 0; i + 8 <= SEED.length; i++) expect(text).not.toContain(SEED.slice(i, i + 8));
  expect(text).not.toMatch(/[0-9a-f]{16,}/i);
}

const responses: Record<string, { status: number; body: string }[]> = {
  truncated: [{ status: 200, body: `{"key":"${SEED}","public_key":"ab` }],
  'HTTP 500 quoting it': [{ status: 500, body: `{"error":"bad key ${SEED}"}` }, { status: 500, body: `internal: key=${SEED}` }],
  '404 quoting it': [{ status: 404, body: `{"error":"Service not found: ${SEED}"}` }],
  'not an object': [{ status: 200, body: `"${SEED}"` }],
};

function transport(getKey: { status: number; body: string }): DstackTransport {
  return {
    async post(path) {
      if (path === '/v1/GetKey') return getKey;
      if (path === '/v1/Info') return { status: 200, body: JSON.stringify(INFO) };
      return { status: 200, body: JSON.stringify({ version: '0.6.4-test', rev: 'x' }) };
    },
  };
}

describe('dstack errors', () => {
  for (const [name, list] of Object.entries(responses)) {
    it(`GetKey ${name}: a fixed message, no part of the response`, async () => {
      for (const res of list) {
        const e = await deriveKeys(new DstackV1(transport(res))).then(() => null, (x: unknown) => x as Error);
        expect(e).toBeInstanceOf(Error);
        expectNoSeed(`${e!.message} ${String(e)} ${JSON.stringify(e)}`);
        expect(e!.message).toMatch(/GetKey/);
      }
    });
  }

  it('a truncated GetKey response never reaches the fatal log', async () => {
    const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\sayso-dstack-test-${process.pid}` : join(tmpdir(), `sayso-dstack-${process.pid}.sock`);
    const server = createServer((req, res) => {
      const body = req.url === '/v1/GetKey' ? `{"key":"${SEED}","public_key":"ab`
        : req.url === '/v1/Info' ? JSON.stringify(INFO) : JSON.stringify({ version: '0.6.4-test', rev: 'x' });
      res.writeHead(200, { 'content-type': 'application/json' }).end(body);
    });
    await new Promise<void>((r) => server.listen(socketPath, r));
    try {
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', DSTACK_SOCKET: socketPath, MANDATE_PRINCIPAL: PRINCIPAL, PORT: '0' },
      });
      let out = '';
      child.stdout.on('data', (d: Buffer) => (out += d.toString()));
      child.stderr.on('data', (d: Buffer) => (out += d.toString()));
      const code = await new Promise<number | null>((r) => child.on('exit', r));
      expect(code).toBe(1);
      expect(out).toMatch(/FATAL: .*GetKey/);
      expectNoSeed(out);
    } finally {
      await new Promise((r) => server.close(r));
    }
  }, 60_000);
});
