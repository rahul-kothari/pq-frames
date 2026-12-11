/**
 * EIP-8141 frame transactions, as hegota-devnet-0 runs them: EIP-8141 at commit 4ac9c0fd, RLP encoding.
 *
 * A frame transaction (type 0x06) has an explicit sender and a list of frames. Each frame is one top-level call:
 *
 *   tx    = 0x06 || rlp([chain_id, nonce_keys, nonce, sender, frames, [max_fee, max_priority_fee], blob_hashes])
 *   frame = [mode, flags, target, [gas, state_gas], value, data]
 *
 * PROOF frames come first. Each one asks a verifier to check a signature and leaves a claim (verifier, key, msg)
 * that later frames test with HASCLAIM. A PROOF frame's data is `key (32 B) || msg (32 B) || proof`.
 *
 * Two hashes matter:
 * - The signature hash is what every signer signs. It covers the whole transaction, but in each PROOF frame it
 *   keeps only the claim and the proof's length. So all signers sign the same hash, and the proofs are attached
 *   afterwards.
 * - The transaction hash also commits to the proof bytes.
 */
import { concat, fromRlp, keccak256, toRlp, type Hex } from 'viem';

export const FRAME_TX_TYPE: Hex = '0x06';

/** Frame modes. */
export const Mode = { DEFAULT: 0, VERIFY: 1, SENDER: 2, PROOF: 3 } as const;

/** Approval scopes: bits 0-1 of a frame's flags, and the operand of APPROVE. */
export const Scope = { NONE: 0, PAYMENT: 1, EXECUTION: 2, EXECUTION_AND_PAYMENT: 3 } as const;

/** Flag bit 2: this frame and the next one succeed together or revert together. */
export const ATOMIC_BATCH_FLAG = 0x04;

/** A PROOF frame's data opens with its claim: key (32 bytes) || msg (32 bytes). */
export const PROOF_CLAIM_LENGTH = 64;

/** A zero `msg` in a claim stands for the transaction's own signature hash. */
export const SIG_HASH_MSG: Hex = `0x${'00'.repeat(32)}`;

export type Frame = {
  mode: number;
  flags: number;
  /** null resolves to the transaction's sender. */
  target: Hex | null;
  /** limits.execution */
  gas: bigint;
  /** limits.state (EIP-8037 state gas) */
  stateGas: bigint;
  value: bigint;
  data: Hex;
};

export type FrameTx = {
  chainId: bigint;
  /** Reserved for keyed nonces; must be empty on hegota-devnet-0. */
  nonceKeys: bigint[];
  nonce: bigint;
  sender: Hex;
  frames: Frame[];
  /** Total fee budget in wei, for execution, state and blob gas together. */
  maxFee: bigint;
  maxPriorityFee: bigint;
  blobHashes: Hex[];
};

// ---- byte helpers ----

const byteLength = (h: Hex): number => (h.length - 2) / 2;

const sliceBytes = (h: Hex, start: number, end?: number): Hex =>
  `0x${h.slice(2 + start * 2, end === undefined ? undefined : 2 + end * 2)}`;

/** RLP scalar: minimal big-endian bytes; zero is the empty string. */
function int(n: bigint | number): Hex {
  const v = BigInt(n);
  if (v < 0n) throw new Error(`negative integer ${v}`);
  if (v === 0n) return '0x';
  const h = v.toString(16);
  return `0x${h.length % 2 ? '0' : ''}${h}`;
}

function toInt(h: unknown, what: string): bigint {
  if (typeof h !== 'string') throw new Error(`${what}: expected a byte string`);
  if (h === '0x') return 0n;
  if (h.startsWith('0x00')) throw new Error(`${what}: integer has a leading zero byte`);
  return BigInt(h);
}

function toBytes(h: unknown, what: string): Hex {
  if (typeof h !== 'string') throw new Error(`${what}: expected a byte string`);
  return h as Hex;
}

function toList(h: unknown, what: string): unknown[] {
  if (!Array.isArray(h)) throw new Error(`${what}: expected a list`);
  return h;
}

// ---- PROOF frame parts ----

/** The claim a PROOF frame opens with: key || msg. */
export const claimOf = (f: Frame): Hex => sliceBytes(f.data, 0, Math.min(PROOF_CLAIM_LENGTH, byteLength(f.data)));

/** The proof: everything after the claim. Only the verifier ever reads it. */
export const proofOf = (f: Frame): Hex =>
  byteLength(f.data) > PROOF_CLAIM_LENGTH ? sliceBytes(f.data, PROOF_CLAIM_LENGTH) : '0x';

// ---- encoding ----

function frameFields(f: Frame, elideProof: boolean): unknown[] {
  const data = elideProof && f.mode === Mode.PROOF ? [claimOf(f), int(byteLength(proofOf(f)))] : f.data;
  return [int(f.mode), int(f.flags), f.target ?? '0x', [int(f.gas), int(f.stateGas)], int(f.value), data];
}

function payload(tx: FrameTx, elideProofs: boolean): unknown[] {
  return [
    int(tx.chainId),
    tx.nonceKeys.map(int),
    int(tx.nonce),
    tx.sender,
    tx.frames.map((f) => frameFields(f, elideProofs)),
    [int(tx.maxFee), int(tx.maxPriorityFee)],
    tx.blobHashes,
  ];
}

/** The raw transaction for eth_sendRawTransaction. */
export function encodeFrameTx(tx: FrameTx): Hex {
  return concat([FRAME_TX_TYPE, toRlp(payload(tx, false) as never)]);
}

/** What the signature hash hashes: every PROOF frame's data becomes [claim, len(proof)]. */
export function signingPreimage(tx: FrameTx): Hex {
  return concat([FRAME_TX_TYPE, toRlp(payload(tx, true) as never)]);
}

/** The hash every signer signs (TXPARAM(0x08) on chain). Proof bytes do not change it; their length does. */
export function sigHash(tx: FrameTx): Hex {
  return keccak256(signingPreimage(tx));
}

/** keccak256 of the concatenated keccak256 digests of every proof, in frame order. */
export function witnessHash(tx: FrameTx): Hex {
  const digests = tx.frames.filter((f) => f.mode === Mode.PROOF).map((f) => keccak256(proofOf(f)));
  return keccak256(digests.length ? concat(digests) : '0x');
}

/** The transaction's identifying hash: binds the signature hash to the proof bytes. */
export function txHash(tx: FrameTx): Hex {
  return keccak256(concat([FRAME_TX_TYPE, toRlp([sigHash(tx), witnessHash(tx)])]));
}

// ---- gas ----

const dataCost = (h: Hex): bigint => {
  let cost = 0n;
  for (let i = 2; i < h.length; i += 2) cost += h.slice(i, i + 2) === '00' ? 4n : 16n;
  return cost;
};

/**
 * The most gas a frame transaction can use (max_gas). The payer escrows max_gas * base fee (plus the tip) when it
 * approves payment, and gets back what is not used. Formula from ethrex docs/eip-8141.md (hegota-devnet-0):
 *
 *   I = 12,000 + 475 * frames + 6,000 * value frames to others + data cost (every proof byte at 16)
 *   F = 12,000 + 64 * encoded frame bytes      (the calldata floor)
 *   max_gas = max(I + sum(gas) + sum(state_gas), F + sum(state_gas))
 */
export function maxGas(tx: FrameTx): bigint {
  const sender = tx.sender.toLowerCase();
  const valueFrames = tx.frames.filter((f) => f.value > 0n && f.target !== null && f.target.toLowerCase() !== sender);
  let intrinsic = 12_000n + 475n * BigInt(tx.frames.length) + 6_000n * BigInt(valueFrames.length);
  let contentBytes = 0n;
  let gas = 0n;
  let stateGas = 0n;
  for (const f of tx.frames) {
    intrinsic += f.mode === Mode.PROOF ? dataCost(claimOf(f)) + 16n * BigInt(byteLength(proofOf(f))) : dataCost(f.data);
    contentBytes += BigInt(byteLength(toRlp(frameFields(f, false) as never)));
    gas += f.gas;
    stateGas += f.stateGas;
  }
  const floor = 12_000n + 64n * contentBytes;
  const standard = intrinsic + gas + stateGas;
  return standard > floor + stateGas ? standard : floor + stateGas;
}

// ---- decoding ----

export function decodeFrameTx(raw: Hex): FrameTx {
  if (!raw.toLowerCase().startsWith(FRAME_TX_TYPE)) throw new Error('not a frame transaction (type 0x06)');
  const top = toList(fromRlp(sliceBytes(raw, 1), 'hex'), 'transaction');
  if (top.length !== 7) throw new Error(`transaction: expected 7 fields, got ${top.length}`);
  const [chainId, nonceKeys, nonce, sender, frames, fees, blobHashes] = top;
  const feeList = toList(fees, 'fees');
  if (feeList.length !== 2) throw new Error('fees: expected [max_fee, max_priority_fee]');
  return {
    chainId: toInt(chainId, 'chain_id'),
    nonceKeys: toList(nonceKeys, 'nonce_keys').map((k) => toInt(k, 'nonce key')),
    nonce: toInt(nonce, 'nonce'),
    sender: toBytes(sender, 'sender'),
    frames: toList(frames, 'frames').map((f, i) => decodeFrame(f, i)),
    maxFee: toInt(feeList[0], 'max_fee'),
    maxPriorityFee: toInt(feeList[1], 'max_priority_fee'),
    blobHashes: toList(blobHashes, 'blob hashes').map((h) => toBytes(h, 'blob hash')),
  };
}

function decodeFrame(raw: unknown, i: number): Frame {
  const f = toList(raw, `frame ${i}`);
  if (f.length !== 6) throw new Error(`frame ${i}: expected 6 fields, got ${f.length}`);
  const [mode, flags, target, limits, value, data] = f;
  const lim = toList(limits, `frame ${i} limits`);
  if (lim.length !== 2) throw new Error(`frame ${i}: expected [gas, state_gas]`);
  const t = toBytes(target, `frame ${i} target`);
  if (t !== '0x' && byteLength(t) !== 20) throw new Error(`frame ${i}: target must be 20 bytes or empty`);
  return {
    mode: Number(toInt(mode, `frame ${i} mode`)),
    flags: Number(toInt(flags, `frame ${i} flags`)),
    target: t === '0x' ? null : t,
    gas: toInt(lim[0], `frame ${i} gas`),
    stateGas: toInt(lim[1], `frame ${i} state gas`),
    value: toInt(value, `frame ${i} value`),
    data: toBytes(data, `frame ${i} data`),
  };
}
