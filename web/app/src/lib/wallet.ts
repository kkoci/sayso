// Concordium Browser Wallet, the same calls as web/proof-test: connect, sign the mandate (32 raw
// bytes of mandate_id), request the identity proof (challenge = mandate_id, account credential),
// and sign the Stop message. Errors come back as plain sentences.
import type { WalletApi } from '@concordium/browser-wallet-api-helpers';
import type { CredentialStatements } from '@concordium/web-sdk';
import { approvalMessage, requiredStatements, revokeMessage, walletSignMessageObject, type AccountSignatureMap, type Mandate } from '@mandate/receipt';

export const TESTNET_GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';

export class WalletError extends Error {}

export interface Wallet {
  /** Already connected account, without a popup, if the wallet allows this site. */
  peek(): Promise<string | null>;
  connect(): Promise<string>;
  signMandate(account: string, mandateIdHex: string): Promise<AccountSignatureMap>;
  prove(mandate: Mandate, mandateIdHex: string): Promise<unknown>;
  signStop(account: string, mandateIdHex: string): Promise<AccountSignatureMap>;
  /** "Allow this once": signs approvalMessage(quote_id, amount), shown as text in the wallet. */
  signApproval(account: string, quoteIdHex: string, amount: string): Promise<AccountSignatureMap>;
}

function plain(e: unknown): WalletError {
  const msg = String((e as Error)?.message ?? e);
  if (/reject|denied|cancel|closed/i.test(msg)) return new WalletError('You said no in the wallet. Nothing was changed.');
  return new WalletError("The wallet didn't answer. Try again.");
}

export function browserWallet(): Wallet {
  let provider: WalletApi | undefined;
  const get = async () => {
    if (provider) return provider;
    const { detectConcordiumProvider } = await import('@concordium/browser-wallet-api-helpers');
    try {
      provider = await detectConcordiumProvider(2000);
    } catch {
      throw new WalletError('Install the Concordium Wallet in this browser, then try again.');
    }
    return provider;
  };
  const checkNetwork = async (p: WalletApi) => {
    const chain = await p.getSelectedChain();
    if (chain && chain !== TESTNET_GENESIS) throw new WalletError('Switch your wallet to Testnet, then try again.');
  };
  return {
    async peek() {
      try {
        const p = await get();
        return (await p.getMostRecentlySelectedAccount()) ?? null;
      } catch {
        return null;
      }
    },
    async connect() {
      const p = await get();
      let accounts: string[];
      try {
        accounts = await p.requestAccounts();
      } catch (e) {
        throw plain(e);
      }
      await checkNetwork(p);
      const a = accounts[0];
      if (!a) throw new WalletError('Add an account to your wallet first.');
      return a;
    },
    async signMandate(account, mid) {
      const p = await get();
      try {
        return (await p.signMessage(account, walletSignMessageObject(mid))) as AccountSignatureMap;
      } catch (e) {
        throw plain(e);
      }
    },
    async prove(mandate, mid) {
      const p = await get();
      const statements: CredentialStatements = [
        { idQualifier: { type: 'cred', issuers: [0, 1, 2, 3, 4, 5, 6, 7] }, statement: requiredStatements(mandate) as never },
      ];
      try {
        const vp = await p.requestVerifiablePresentation(mid, statements);
        return JSON.parse(vp.toString()) as unknown;
      } catch (e) {
        throw plain(e);
      }
    },
    async signStop(account, mid) {
      const p = await get();
      try {
        return (await p.signMessage(account, revokeMessage(mid))) as AccountSignatureMap;
      } catch (e) {
        throw plain(e);
      }
    },
    async signApproval(account, qid, amount) {
      const p = await get();
      try {
        return (await p.signMessage(account, approvalMessage(qid, amount))) as AccountSignatureMap;
      } catch (e) {
        throw plain(e);
      }
    },
  };
}

/** Preview: looks connected, signs nothing. */
export function previewWallet(): Wallet {
  const fake = { 0: { 0: 'preview' } } as AccountSignatureMap;
  return {
    peek: async () => 'preview',
    connect: async () => 'preview',
    signMandate: async () => fake,
    prove: async () => ({ preview: true }),
    signStop: async () => fake,
    signApproval: async () => fake,
  };
}
