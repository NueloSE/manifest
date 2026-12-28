// SEP-53 signed messages: ed25519 over SHA-256("Stellar Signed Message:\n" + message).
// https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md

import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { bytesToBase64, decodeSignature } from "./encoding.ts";

/** Signs a message as SEP-53 describes and returns the signature as base64. */
export function signSep53Message(keypair: Keypair, message: string | Uint8Array): string {
  return bytesToBase64(keypair.signMessage(message));
}

export interface VerifySep53Params {
  /** The signer's account address (G...). */
  address: string;
  /** The exact message that was signed: a UTF-8 string or raw bytes. */
  message: string | Uint8Array;
  /** The 64-byte signature, base64 or hex encoded. */
  signature: string;
}

/**
 * Checks a SEP-53 signature. Returns false, never throws, for a bad address,
 * a malformed signature or a signature that does not match.
 *
 * A valid signature proves control of the key behind a normal (G) account.
 * It does not cover multisig thresholds or contract (C) accounts; those use
 * the on-chain authorization proof instead.
 */
export function verifySep53Message({ address, message, signature }: VerifySep53Params): boolean {
  if (!StrKey.isValidEd25519PublicKey(address)) return false;
  const decoded = decodeSignature(signature);
  if (!decoded) return false;
  try {
    return Keypair.fromPublicKey(address).verifyMessage(message, decoded.bytes);
  } catch {
    return false;
  }
}
