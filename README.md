# pq-frames

Working examples of [EIP-8141 frame transactions](https://eips.ethereum.org/EIPS/eip-8141) with post-quantum
accounts, on **hegota-devnet-0**. Each POC is a small Solidity contract plus a script that builds, signs and sends
the frame transaction, and a doc that walks through it frame by frame.

## POCs

| POC | What it shows | Doc |
|---|---|---|
| 1 | A user's PQ account signs a Permit2 batch permit for two ERC-20 transfers, plus an ETH transfer. Alice (another user) sends the transaction that carries the user's signatures as PROOF frames, and pays the gas. Permit2 is the mainnet bytecode, unchanged. | [docs/poc1-pq-permit2.md](docs/poc1-pq-permit2.md) |

## The devnet: hegota-devnet-0
Spec and EIP pins:
https://notes.ethereum.org/@ethpandaops/hegota-devnet-0.

- EIP-8141 (at `4ac9c0fd`) with PROOF frames and protocol verifiers: secp256k1 `0x…81a1`, P-256 `0x…81a2`,
  leanSPHINCS `0x…81a3`. Also EIP-7851 (`SETSELFDELEGATE`), EIP-8151 (`ecrecover` restricted for accounts with
  code) and EIP-8483. 
- RPC `https://rpc.hegota-devnet-0.ethpandaops.io`, 
- Explorer `https://dora.hegota-devnet-0.ethpandaops.io`,
- Faucet `https://faucet.hegota-devnet-0.ethpandaops.io` (expected endpoints, following ethPandaOps naming).

Until the devnet is up, or for fast iteration, run a local node with the same client image (ethrex, built from its
`hegota-devnet-0` branch). See [Run](#run).

## Prerequisites

| Tool | For | Version tested |
|---|---|---|
| Node.js ≥ 22.18 | the scripts (TypeScript, run directly) | 26.14 |
| C++ compiler, CMake, Boost | building our solc (`solc/`) | GCC 15.2, CMake 4.2, Boost 1.90 |
| Rust | building the leanSPHINCS signer (`tools/leansphincs/`) | 1.100 |
| Docker | the local node (optional) | 29 |

(we have a forked version of solc with all the new opcodes)

On Ubuntu:

```sh
sudo apt-get install build-essential cmake libboost-filesystem-dev libboost-program-options-dev libboost-test-dev docker.io
curl --proto '=https' -sSf https://sh.rustup.rs | sh -s -- --profile minimal
```

## Install

```sh
npm install
./solc/build.sh                  # bin/solc: the EIP-8141 solc fork + hegota.patch (see solc/README.md)
./tools/leansphincs/build.sh     # bin/leansphincs: keys, signatures, verification
npm test                         # frame-tx encoding vs the EIP's vectors; leanSPHINCS vs its known answer
```

## Run

Locally:

```sh
./scripts/local-node.sh                    # ethrex, hegota-devnet-0 image, dev mode, chain id 9
node scripts/poc1_pq_permit2.ts
./scripts/local-node.sh stop
```

On the devnet:

```sh
NETWORK=hegota-devnet-0 node scripts/poc1_pq_permit2.ts --dry-run
```

The first run creates `keys/funder.key` (git-ignored) and prints its address. Fund it from the faucet with about
0.1 ETH: it pays for deploying Permit2 (14.4M gas, mostly for its 9 KB of code), the tokens and the accounts, and for
funding the accounts. `--dry-run` runs that setup and the user's Permit2 approval, then builds and prints the POC
transaction without sending it. Then run without `--dry-run`. `FUNDER_KEY` and `RPC_URL` override the key and the
endpoint.

## Layout

| Path | What |
|---|---|
| `contracts/PQAccount.sol` | an account whose owner signs with leanSPHINCS: `verify()` for its own transactions, ERC-1271 `isValidSignature()` for apps such as Permit2, `transferEth()` for signed ETH transfers |
| `contracts/vendor/Permit2.json` | Uniswap's Permit2: ABI and the creation bytecode of its mainnet deployment |
| `contracts/lib/Frame.sol` | `hasClaim`, `sigHash`, `approve`, `allowedScope` over the EIP-8141 instructions |
| `contracts/TestToken.sol` | a minimal ERC-20 |
| `scripts/lib/frametx.ts` | frame transaction encoding, signature hash, transaction hash, max gas |
| `scripts/lib/leansphincs.ts` | keys, signatures and PROOF frames for leanSPHINCS |
| `scripts/pocN_*.ts`, `docs/pocN-*.md`, `docs/pocN-*.html` | per POC: the script, a walk-through, and a frame-by-frame page from one run |
| `solc/` | `hegota.patch` for the solc fork, and its build script |
| `tools/leansphincs/` | the signer, a thin CLI over leanVM's `lean_sphincs` crate at the commit ethrex links |
| `test/` | encoding and signer tests |

## Devnet details that differ from the EIP text

hegota-devnet-0 runs leanVM `bindings-v0.23.0-beta.3`, whose leanSPHINCS has 36-byte public keys and 5,646-byte
signatures. A claim's key is `keccak256(publicKey)`, the proof is `publicKey ‖ signature`, and the signature signs
`msg ‖ 0x00000000`. The current EIP text uses a 32-byte public key as the key. Only `scripts/lib/leansphincs.ts`
knows this format; the contracts store the 32-byte claim key either way.

## References

- [pq.ethereum.org](https://pq.ethereum.org): Ethereum's post-quantum security site.
- pq-chain-analysis ([site](https://ethereum.github.io/pq-chain-analysis/), [repo](https://github.com/ethereum/pq-chain-analysis)):
  the smart contract patterns that break under post-quantum signatures, with a census of contracts that use them.
- [Forkcast](https://forkcast.org): the Ethereum upgrade tracker. Its [Hegotá page](https://forkcast.org/upgrade/hegota/)
  lists the EIPs in the upgrade.

## License

MIT ([LICENSE](LICENSE)), except `solc/hegota.patch`: it modifies the Solidity compiler, so it is GPL-3.0 like
Solidity. `contracts/vendor/Permit2.json` holds Uniswap's Permit2 (MIT) unchanged.
