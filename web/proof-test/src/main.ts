import { detectConcordiumProvider, type WalletApi } from '@concordium/browser-wallet-api-helpers';
import type { CredentialStatements } from '@concordium/web-sdk';
import { formatTimestamp, mandateId, requiredStatements, toHex, validateMandate, type Mandate } from '@mandate/receipt';
import { sha256 } from '@noble/hashes/sha2.js';
import fixture from '../../../fixtures/mandate.example.json';

const TESTNET_GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const btn = (id: string) => $<HTMLButtonElement>(id);
const mandateBox = $<HTMLTextAreaElement>('mandate');

let provider: WalletApi | undefined;
let account: string | undefined;
let locked: { mandate: Mandate; id: string } | undefined;
let lastProof: { json: string; wrong: boolean } | undefined;

mandateBox.value = JSON.stringify(fixture, null, 2);
refresh();
mandateBox.addEventListener('input', refresh);

function readMandate(): Mandate | undefined {
  $('mandateErr').textContent = '';
  try {
    const m = JSON.parse(mandateBox.value) as Mandate;
    validateMandate(m);
    return m;
  } catch (e) {
    $('mandateErr').textContent = (e as Error).message;
    return undefined;
  }
}

function refresh() {
  const m = readMandate();
  $('mid').textContent = m ? mandateId(m) : '-';
  $('stmt').textContent = m ? JSON.stringify(requiredStatements(m)) : '-';
}

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
}

btn('connect').onclick = async () => {
  try {
    provider = await detectConcordiumProvider(3000);
    const accounts = await provider.requestAccounts();
    account = accounts[0];
    const chain = await provider.getSelectedChain();
    const ok = chain === TESTNET_GENESIS;
    const net = ok ? 'testnet' : `NOT testnet (${chain})`;
    $('conn').textContent = `Connected: ${account ?? '(no account)'} on ${net}`;
    $('conn').className = ok ? 'muted' : 'bad';
    provider.on('accountChanged', (a) => {
      account = a;
      $('conn').textContent = `Connected: ${a} on ${net}`;
    });
  } catch (e) {
    $('conn').textContent = `Could not connect: ${(e as Error).message}. Is the Concordium Browser Wallet installed and unlocked?`;
    $('conn').className = 'bad';
  }
};

btn('usePrincipal').onclick = () => {
  if (locked) return alert('Mandate is locked. Reload the page to start over.');
  if (!account) return alert('Connect the wallet first.');
  const m = JSON.parse(mandateBox.value) as Mandate;
  m.principal_account = account;
  m.nonce = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const now = Math.floor(Date.now() / 1000);
  const day = now - (now % 86400);
  m.not_before = formatTimestamp(day);
  m.expiry = formatTimestamp(day + 7 * 86400 - 1);
  mandateBox.value = JSON.stringify(m, null, 2);
  refresh();
};

btn('lock').onclick = () => {
  const m = readMandate();
  if (!m) return;
  locked = { mandate: m, id: mandateId(m) };
  mandateBox.readOnly = true;
  btn('lock').disabled = true;
  for (const id of ['dlMandate', 'prove', 'proveWrong']) btn(id).disabled = false;
};

btn('dlMandate').onclick = () => {
  if (locked) download('m.json', JSON.stringify(locked.mandate, null, 2) + '\n');
};

async function prove(challenge: string, wrong: boolean) {
  if (!provider || !locked) return alert('Connect the wallet and lock the mandate first.');
  const statements: CredentialStatements = [
    {
      // Account credential ("cred"): the proof names a credential ID the verifier can tie to an account.
      idQualifier: { type: 'cred', issuers: [0, 1, 2, 3, 4, 5, 6, 7] },
      statement: requiredStatements(locked.mandate) as never,
    },
  ];
  const label = wrong ? 'wrong challenge' : 'challenge = mandate_id';
  $('proofStatus').textContent = `Waiting for the wallet (${label})...`;
  try {
    const vp = await provider.requestVerifiablePresentation(challenge, statements);
    const json = vp.toString();
    lastProof = { json, wrong };
    const parsed = JSON.parse(json) as { verifiableCredential: { credentialSubject: { id: string } }[] };
    $('proof').textContent = JSON.stringify(parsed, null, 2);
    const cred = parsed.verifiableCredential[0]?.credentialSubject.id;
    $('proofStatus').textContent = `Got proof (${label}). Credential: ${cred}. Account selected in wallet: ${account}.`;
    btn('dlProof').disabled = false;
  } catch (e) {
    $('proofStatus').textContent = `Wallet error: ${(e as Error)?.message ?? String(e)}`;
  }
}

btn('prove').onclick = () => {
  if (locked) void prove(locked.id, false);
};
btn('proveWrong').onclick = () => {
  if (locked) void prove(toHex(sha256(new TextEncoder().encode('not-this-mandate:' + locked.id))), true);
};
btn('dlProof').onclick = () => {
  if (!lastProof) return;
  const name = lastProof.wrong ? 'p-wrong-challenge.json' : `p-${(account ?? 'unknown').slice(0, 6)}.json`;
  download(name, lastProof.json + '\n');
};
