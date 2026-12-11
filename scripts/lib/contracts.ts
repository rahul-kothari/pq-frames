/**
 * Compiles contracts/ with bin/solc (built by solc/build.sh), loads vendored bytecode, and deploys contracts.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import type { Abi, Hex, PublicClient, WalletClient } from 'viem';

export const EVM_VERSION = 'osaka+eip8141+eip7851';

const root = new URL('../../', import.meta.url).pathname;
const solc = `${root}bin/solc`;

export type Artifact = { abi: Abi; bytecode: Hex };

export function compile(files = ['contracts/PQAccount.sol', 'contracts/TestToken.sol']): Record<string, Artifact> {
  if (!existsSync(solc)) throw new Error(`${solc} not found: run solc/build.sh`);
  const json = execFileSync(
    solc,
    ['--evm-version', EVM_VERSION, '--optimize', '--combined-json', 'abi,bin', '--base-path', '.', ...files],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 },
  );
  const out: Record<string, Artifact> = {};
  for (const [id, c] of Object.entries(JSON.parse(json).contracts as Record<string, { abi: Abi; bin: string }>)) {
    if (c.bin) out[id.split(':')[1]] = { abi: c.abi, bytecode: `0x${c.bin}` };
  }
  return out;
}

/** Uniswap's Permit2, unchanged: the creation bytecode of its mainnet deployment (contracts/vendor/Permit2.json). */
export function loadPermit2(): Artifact {
  const { abi, bytecode } = JSON.parse(readFileSync(`${root}contracts/vendor/Permit2.json`, 'utf8'));
  return { abi, bytecode };
}

export async function deploy(
  client: PublicClient,
  wallet: WalletClient,
  artifact: Artifact,
  args: unknown[] = [],
  value = 0n,
): Promise<Hex> {
  const hash = await wallet.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args,
    value,
    account: wallet.account!,
    chain: wallet.chain,
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error(`deploy failed: ${hash}`);
  return receipt.contractAddress;
}
