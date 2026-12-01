// Browser-safe: no Node imports.
export const TESTNET_GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';

export function networkName(genesis: string): 'Testnet' {
  if (genesis === TESTNET_GENESIS) return 'Testnet';
  throw new Error(`unsupported network genesis ${genesis} (this run is testnet only)`);
}
