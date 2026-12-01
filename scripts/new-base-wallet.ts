// A fresh EVM wallet for the Phala deploy on Base (docs/phala-deploy.md step 4).
//
// The private key is written to ~/sayso-base.key (outside the repo, file mode 600) and is never
// printed or logged. Only the address is printed. It refuses to overwrite an existing key file.
//
//   tsx new-base-wallet.ts [--out <path>]      (default ~/sayso-base.key)
import { chmodSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';

const { values } = parseArgs({ options: { out: { type: 'string' } } });
const out = resolve(values.out ?? join(homedir(), 'sayso-base.key'));

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
if (out === repo || out.toLowerCase().startsWith((repo + sep).toLowerCase())) {
  console.error('Refusing to write the key inside the repo. Pick a path outside it.');
  process.exit(1);
}

const key = generatePrivateKey();
const address = privateKeyToAddress(key);
try {
  // 'wx': fail if the file exists, so an existing wallet is never overwritten.
  writeFileSync(out, key + '\n', { mode: 0o600, flag: 'wx' });
} catch (e) {
  const code = (e as NodeJS.ErrnoException).code;
  console.error(code === 'EEXIST' ? `${out} already exists. Not overwriting it.` : `Couldn't write ${out} (${code ?? 'error'}).`);
  process.exit(1);
}
chmodSync(out, 0o600);

console.log(`Address: ${address}`);
console.log(`Key file: ${out} (mode 600; the key was not printed)`);
if (process.platform === 'win32') {
  console.log('Note: Windows ignores Unix file modes. The file is readable by your user account; keep it out of synced folders.');
}
