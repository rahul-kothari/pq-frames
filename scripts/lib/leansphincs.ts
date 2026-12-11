/**
 * leanSPHINCS, the post-quantum signature scheme behind LEANSPHINCS_VERIFIER (0x81a3), through bin/leansphincs
 * (built by tools/leansphincs/build.sh from the leanVM code the devnet's clients link).
 *
 * DEVNET-ONLY: hegota-devnet-0 runs leanVM bindings-v0.23.0-beta.3. There:
 * - a public key is 36 bytes and a signature 5,646 bytes;
 * - a claim's key is keccak256(publicKey);
 * - the proof in a PROOF frame is publicKey || signature (5,682 bytes);
 * - the signature signs the 36-byte message msg || 0x00000000.
 * The current EIP-8141 text instead uses a 32-byte public key as the claim key. Only this file knows the format.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { concat, keccak256, toHex, type Hex } from 'viem';
import { Mode, type Frame } from './frametx.ts';

export const VERIFIER: Hex = '0x00000000000000000000000000000000000081a3';
export const PUBLIC_KEY_BYTES = 36;
export const SIGNATURE_BYTES = 5646;
export const PROOF_BYTES = PUBLIC_KEY_BYTES + SIGNATURE_BYTES;
/** Verification costs 21,200 gas; a proof frame also pays 100 to enter the verifier. */
export const PROOF_FRAME_GAS = 21_300n;

const bin = new URL('../../bin/leansphincs', import.meta.url).pathname;

function run(args: string[], stdin?: string): string {
  if (!existsSync(bin)) throw new Error(`${bin} not found: run tools/leansphincs/build.sh`);
  return execFileSync(bin, args, { input: stdin, encoding: 'utf8' }).trim();
}

export type LeanKey = {
  /** 32 random bytes. Kept in memory only. */
  secretKey: Hex;
  publicKey: Hex;
  /** What PROOF frames and HASCLAIM name the signer by. */
  claimKey: Hex;
};

export function generateKey(): LeanKey {
  const secretKey = toHex(randomBytes(32));
  const publicKey = run(['pubkey'], secretKey) as Hex;
  return { secretKey, publicKey, claimKey: keccak256(publicKey) };
}

/** Signs a 32-byte message (a digest, or a transaction's signature hash). */
export function sign(key: LeanKey, message: Hex): Hex {
  return run(['sign', concat([message, '0x00000000'])], key.secretKey) as Hex;
}

export function verify(publicKey: Hex, message: Hex, signature: Hex): boolean {
  try {
    return run(['verify', publicKey, concat([message, '0x00000000']), signature]) === 'true';
  } catch {
    return false;
  }
}

/**
 * A PROOF frame claiming that `key` signed `message`. Pass `signature` = null to leave room for a signature over
 * the transaction itself: the signature hash covers the proof's length, not its bytes, so the frame is filled in
 * after signing.
 */
export function proofFrame(key: LeanKey, message: Hex, signature: Hex | null, gas = PROOF_FRAME_GAS): Frame {
  const proof = signature === null ? toHex(new Uint8Array(PROOF_BYTES)) : concat([key.publicKey, signature]);
  return { mode: Mode.PROOF, flags: 0, target: VERIFIER, gas, stateGas: 0n, value: 0n, data: concat([key.claimKey, message, proof]) };
}
