// Write a Browser Wallet style <address>.export file for SPENDING, CONTROL, PRINCIPAL and SHOP, from
// private keys you paste (the wallet shows them as text and has no export button). You run this
// yourself; nobody else sees the keys.
//
//   cd scripts
//   pnpm exec tsx make-export-files.ts [--out <folder>]   (default: sayso-secrets in your home folder) [--accounts ../out/accounts.json]
//
// For each account: hidden prompt for the private key, the public key derived from it is compared with
// key 0 of that account on testnet (read-only), and the file is written in the format that
// concordium-client 10 (`config account import <file> --name <name>`) and web-sdk's parseWallet read.
// Never prints a key, never overwrites a file, sends nothing.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as ed from '@noble/ed25519';
import { credential0 } from './lib.js';

export const ACCOUNTS = [
  ['SPENDING', 'spending'],
  ['CONTROL', 'control'],
  ['PRINCIPAL', 'principal'],
  ['SHOP', 'shop'],
] as const;

export interface OnChain {
  credId: string;
  /** Verify keys of credential 0, by key index. */
  keys: Record<string, string>;
  threshold: number;
  accountThreshold: number;
  credentials: number;
}
export type Lookup = (address: string) => Promise<OnChain>;
export type ReadKey = (prompt: string) => Promise<string>;

/** A wrong-format or wrong-key answer: the user is asked again. The message never contains the key. */
export class KeyRejected extends Error {}

/**
 * The private key as 32 bytes. The Browser Wallet shows the ed25519 key as 64 hex characters. Also
 * accepted: a leading 0x, spaces and line breaks anywhere, upper case, and 128 hex characters
 * (private key followed by its public key, as some tools print it).
 */
export async function parsePrivateKey(text: string): Promise<{ signKey: string; verifyKey: string }> {
  const hex = text.replace(/\s+/g, '').replace(/^0x/i, '').toLowerCase();
  if (hex.length === 0) throw new KeyRejected('Nothing was pasted.');
  if (!/^[0-9a-f]+$/.test(hex)) {
    throw new KeyRejected('That is not a private key: it should be hexadecimal (0-9 and a-f only), as the wallet shows it.');
  }
  if (hex.length !== 64 && hex.length !== 128) {
    throw new KeyRejected(`That is not a private key: expected 64 hex characters, got ${hex.length}. Copy the whole key from the wallet.`);
  }
  const signKey = hex.slice(0, 64);
  const verifyKey = Buffer.from(await ed.getPublicKeyAsync(Buffer.from(signKey, 'hex'))).toString('hex');
  if (hex.length === 128 && hex.slice(64) !== verifyKey) {
    throw new KeyRejected('That is 128 hex characters, but the second half is not the public key of the first. Copy only the private key.');
  }
  return { signKey, verifyKey };
}

/** The file content: the Browser Wallet's single-account export, version 0. */
export function exportFile(address: string, credId: string, signKey: string, verifyKey: string): string {
  return JSON.stringify(
    {
      type: 'concordium-browser-wallet-account',
      v: 0,
      environment: 'testnet',
      value: {
        accountKeys: { keys: { '0': { keys: { '0': { signKey, verifyKey } }, threshold: 1 } }, threshold: 1 },
        credentials: { '0': credId },
        address,
      },
    },
    null,
    2,
  ) + '\n';
}

export async function makeExportFiles(p: {
  accounts: Record<string, { address: string }>;
  outDir: string;
  readKey: ReadKey;
  lookup: Lookup;
  log: (line: string) => void;
  /** Stop asking after this many rejected answers for one account. */
  maxTries?: number;
}): Promise<{ written: string[]; skipped: string[] }> {
  const written: string[] = [];
  const skipped: string[] = [];
  for (const [label, key] of ACCOUNTS) {
    const address = p.accounts[key]?.address;
    if (!address) throw new Error(`${label}: no address in the accounts file (key "${key}")`);
    const file = `${address}.export`;
    const path = join(p.outDir, file);
    if (existsSync(path)) {
      p.log(`${label}  ${file}  already exists, not overwritten`);
      skipped.push(path);
      continue;
    }

    const chain = await p.lookup(address);
    if (chain.credentials !== 1 || chain.accountThreshold !== 1 || chain.threshold !== 1 || Object.keys(chain.keys).length !== 1 || !chain.keys['0']) {
      throw new Error(`${label}: expected 1 credential with 1 key and thresholds 1 on chain; this account has ${chain.credentials} credential(s), ` +
        `${Object.keys(chain.keys).length} key(s), thresholds ${chain.threshold}/${chain.accountThreshold}. Not written.`);
    }

    let pair: { signKey: string; verifyKey: string } | undefined;
    for (let tries = 0; !pair; tries++) {
      if (p.maxTries !== undefined && tries >= p.maxTries) throw new Error(`${label}: too many wrong answers, stopped.`);
      try {
        const candidate = await parsePrivateKey(await p.readKey(`Paste the private key for ${label} (${address.slice(0, 6)}...): `));
        if (candidate.verifyKey !== chain.keys['0']) throw new KeyRejected(`This key isn't for ${label}.`);
        pair = candidate;
      } catch (e) {
        if (!(e instanceof KeyRejected)) throw e;
        p.log(`${e.message} Try again.`);
      }
    }

    // 'wx': fails if the file appeared in the meantime. 0o600 where the OS supports it (the folder's ACL on Windows).
    writeFileSync(path, exportFile(address, chain.credId, pair.signKey, pair.verifyKey), { flag: 'wx', mode: 0o600 });
    p.log(`${label}  ${file}  OK`);
    written.push(path);
  }
  return { written, skipped };
}

/** Read one line from the terminal without echoing it. Ctrl+C aborts. */
export function readHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new Error('Run this in a terminal (PowerShell), so the key is read without being shown.');
  process.stdout.write(prompt);
  return new Promise((done, fail) => {
    let value = '';
    const onData = (chunk: Buffer) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          finish();
          process.stdout.write('\n');
          done(value);
          return;
        }
        if (ch === '\u0003') {
          finish();
          process.stdout.write('\n');
          fail(new Error('Stopped (Ctrl+C). Nothing was written for this account.'));
          return;
        }
        if (ch === '\u0008' || ch === '\u007f') value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
    };
    const finish = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

export const chainLookup: Lookup = async (address) => {
  const c = await credential0(address);
  return { credId: c.credId, keys: c.keys, threshold: c.threshold, accountThreshold: c.accountThreshold, credentials: Object.keys(c.info.accountCredentials).length };
};

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: join(homedir(), 'sayso-secrets') },
      accounts: { type: 'string', default: fileURLToPath(new URL('../out/accounts.json', import.meta.url)) },
    },
  });
  const outDir = resolve(values.out!);
  const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const rel = relative(repo, outDir);
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) throw new Error(`--out ${outDir} is inside the repo. Use a folder outside it.`);
  if (/onedrive/i.test(outDir)) throw new Error(`--out ${outDir} looks like a OneDrive folder. Use a folder that isn't synced.`);
  if (!existsSync(outDir)) throw new Error(`--out ${outDir} does not exist. Create it first, readable only by you.`);

  const accounts = JSON.parse(readFileSync(values.accounts!, 'utf8')) as Record<string, { address: string }>;
  if ((accounts as { network?: string }).network !== undefined && (accounts as { network?: string }).network !== 'testnet') {
    throw new Error(`${values.accounts} is for network "${(accounts as { network?: string }).network}", not testnet.`);
  }
  await makeExportFiles({ accounts, outDir, readKey: readHidden, lookup: chainLookup, log: (l) => console.log(l) });
}

const samePath = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && samePath(resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  main().catch((e: unknown) => {
    // No key is ever put into an error message, so printing the message is safe.
    console.error((e as Error).message);
    process.exit(1);
  });
}
