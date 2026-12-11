/**
 * Which chain the scripts talk to, and the account that pays for setup (deploying and funding contracts).
 *
 *   NETWORK=local            (default) a local ethrex node from the hegota-devnet-0 image: scripts/local-node.sh
 *   NETWORK=hegota-devnet-0  the public devnet
 *   RPC_URL=...              overrides the network's RPC endpoint
 *
 * Setup uses an ordinary ECDSA account. The POCs themselves sign only with leanSPHINCS.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, defineChain, http, toHex, type Hex, type PublicClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

/** The first of ethrex's public test keys (fixtures/keys/private_keys_l1.txt), funded in its dev genesis. Local only. */
const LOCAL_DEV_KEY: Hex = '0x941e103320615d394a55708be13e45994c7d93b932b064dbcb2b511fe3254e2e';

const keysDir = new URL('../../keys/', import.meta.url).pathname;

type NetworkConfig = { rpcUrl: string; explorer?: string; funderKey: () => Hex };

const networks: Record<string, NetworkConfig> = {
  local: { rpcUrl: 'http://127.0.0.1:8545', funderKey: () => LOCAL_DEV_KEY },
  'hegota-devnet-0': {
    rpcUrl: 'https://rpc.hegota-devnet-0.ethpandaops.io',
    explorer: 'https://dora.hegota-devnet-0.ethpandaops.io',
    funderKey: () => devnetFunderKey(),
  },
};

/** FUNDER_KEY, or keys/funder.key, created on first use. Fund its address from the devnet faucet. */
function devnetFunderKey(): Hex {
  if (process.env.FUNDER_KEY) return process.env.FUNDER_KEY as Hex;
  const file = `${keysDir}funder.key`;
  if (!existsSync(file)) {
    mkdirSync(keysDir, { recursive: true });
    writeFileSync(file, `${generatePrivateKey()}\n`, { mode: 0o600 });
  }
  return readFileSync(file, 'utf8').trim() as Hex;
}

export async function connect() {
  const name = process.env.NETWORK ?? 'local';
  const config = networks[name];
  if (!config) throw new Error(`unknown NETWORK "${name}": use ${Object.keys(networks).join(' or ')}`);
  const rpcUrl = process.env.RPC_URL ?? config.rpcUrl;
  const transport = http(rpcUrl, { timeout: 60_000 });
  const probe = createPublicClient({ transport });
  const chainId = await probe.getChainId();
  const chain = defineChain({
    id: chainId,
    name,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const client = createPublicClient({ chain, transport });
  const funder = createWalletClient({ account: privateKeyToAccount(config.funderKey()), chain, transport });
  return { name, rpcUrl, explorer: config.explorer, chainId, client, funder };
}

/** Sends a raw frame transaction (type 0x06) and returns its hash. */
export async function sendRawTransaction(client: PublicClient, raw: Hex): Promise<Hex> {
  return (await client.request({ method: 'eth_sendRawTransaction', params: [raw] })) as Hex;
}

export type FrameReceipt = {
  status: Hex;
  gasUsed: Hex;
  executionGasUsed: Hex;
  stateGasUsed: Hex;
  logs: unknown[];
};

export type FrameTxReceipt = {
  transactionHash: Hex;
  blockNumber: Hex;
  status: Hex;
  gasUsed: Hex;
  effectiveGasPrice?: Hex;
  payer: Hex;
  frameReceipts: FrameReceipt[];
};

/** Polls for a receipt. Raw JSON: viem does not know the frame receipt fields (payer, frameReceipts). */
export async function waitForFrameReceipt(client: PublicClient, hash: Hex, timeoutMs = 180_000): Promise<FrameTxReceipt> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const receipt = await client.request({ method: 'eth_getTransactionReceipt', params: [hash] } as never);
    if (receipt) return receipt as FrameTxReceipt;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(`no receipt for ${hash} after ${timeoutMs / 1000}s`);
}

export const hex = (n: bigint | number) => toHex(n);
