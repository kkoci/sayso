import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

export { TESTNET_GENESIS, networkName } from './network.js';

/** Read-only gRPC client. The verifier never sends transactions. */
export function grpcClient(): ConcordiumGRPCNodeClient {
  const node = process.env.CONCORDIUM_NODE ?? 'grpc.testnet.concordium.com:20000';
  const [host, port] = node.split(':');
  const insecure = process.env.CONCORDIUM_NODE_INSECURE === '1';
  return new ConcordiumGRPCNodeClient(host!, Number(port ?? 20000), insecure ? credentials.createInsecure() : credentials.createSsl(), {
    timeout: 20000,
  });
}
