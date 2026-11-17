import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

export const TESTNET_GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';

/** Read-only gRPC client. The verifier never sends transactions. */
export function grpcClient(): ConcordiumGRPCNodeClient {
  const node = process.env.CONCORDIUM_NODE ?? 'grpc.testnet.concordium.com:20000';
  const [host, port] = node.split(':');
  const insecure = process.env.CONCORDIUM_NODE_INSECURE === '1';
  return new ConcordiumGRPCNodeClient(host!, Number(port ?? 20000), insecure ? credentials.createInsecure() : credentials.createSsl(), {
    timeout: 20000,
  });
}

export function networkName(genesis: string): 'Testnet' {
  if (genesis === TESTNET_GENESIS) return 'Testnet';
  throw new Error(`unsupported network genesis ${genesis} (this run is testnet only)`);
}
