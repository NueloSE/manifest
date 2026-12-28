// Soroban authorization-entry signatures: what a wallet's signAuthEntry returns.
//
// A wallet signs SHA-256 of a HashIdPreimage. Protocol 30 has two kinds:
//   legacy: ENVELOPE_TYPE_SOROBAN_AUTHORIZATION (SOROBAN_CREDENTIALS_ADDRESS)
//   v2:     ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS (CAP-71, binds the address)

import {
  Address,
  StrKey,
  Keypair,
  buildAuthorizationEntryPreimage,
  hash,
  xdr,
} from "@stellar/stellar-sdk";
import { base64ToBytes, bytesToBase64, decodeSignature } from "./encoding.ts";

export type AuthEntryKind = "legacy" | "v2";

export interface BuildPreimageParams {
  /** The account that must authorize the call (G... or C...). */
  address: string;
  /** The contract call being authorized. */
  invocation: xdr.SorobanAuthorizedInvocation;
  /** Soroban's replay-protection nonce for this entry. */
  nonce: bigint;
  /** The ledger before which the signature stays valid. */
  validUntilLedgerSeq: number;
  networkPassphrase: string;
  kind: AuthEntryKind;
}

/** Builds an unsigned authorization entry for one address. */
export function buildAuthEntry(params: Omit<BuildPreimageParams, "validUntilLedgerSeq" | "networkPassphrase">) {
  const credentials = new xdr.SorobanAddressCredentials({
    address: Address.fromString(params.address).toScAddress(),
    nonce: params.nonce,
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });
  return new xdr.SorobanAuthorizationEntry({
    credentials:
      params.kind === "v2"
        ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(credentials)
        : xdr.SorobanCredentials.sorobanCredentialsAddress(credentials),
    rootInvocation: params.invocation,
  });
}

/** Returns the base64 XDR preimage a wallet's signAuthEntry expects. */
export function buildAuthEntryPreimage(params: BuildPreimageParams): string {
  const entry = buildAuthEntry(params);
  const preimage = buildAuthorizationEntryPreimage(
    entry,
    params.validUntilLedgerSeq,
    params.networkPassphrase,
  );
  return bytesToBase64(preimage.toXdr());
}

/** Signs a preimage with a local key, as a wallet would. For tests and scripts. */
export function signAuthEntryPreimage(keypair: Keypair, preimageXdr: string): string {
  const bytes = base64ToBytes(preimageXdr);
  if (!bytes) throw new Error("preimage is not valid base64");
  return bytesToBase64(keypair.sign(hash(bytes)));
}

export interface VerifyAuthEntryParams {
  /** The normal (G) account expected to have signed. */
  address: string;
  /** The base64 XDR preimage that was given to the wallet. */
  preimageXdr: string;
  /** The wallet's signature, base64 or hex encoded. */
  signature: string;
}

/**
 * Checks a wallet's signature over an authorization preimage. Returns the
 * preimage kind when the signature is valid, or null. Never throws.
 *
 * A v2 preimage names its signer, and a mismatch with `address` fails. A legacy
 * preimage names no signer: pass the address the preimage was issued to, never
 * an address the client supplies.
 */
export function verifyAuthEntrySignature({
  address,
  preimageXdr,
  signature,
}: VerifyAuthEntryParams): AuthEntryKind | null {
  if (!StrKey.isValidEd25519PublicKey(address)) return null;
  const bytes = base64ToBytes(preimageXdr);
  const decoded = decodeSignature(signature);
  if (!bytes || !decoded) return null;

  let preimage: xdr.HashIdPreimage;
  try {
    preimage = xdr.HashIdPreimage.fromXdr(bytes);
  } catch {
    return null;
  }

  let kind: AuthEntryKind;
  if (preimage.type === "envelopeTypeSorobanAuthorization") {
    kind = "legacy";
  } else if (preimage.type === "envelopeTypeSorobanAuthorizationWithAddress") {
    // v2 binds the authorizing address into the payload: it must be the signer.
    const bound = Address.fromScAddress(preimage.value.address).toString();
    if (bound !== address) return null;
    kind = "v2";
  } else {
    return null;
  }

  try {
    return Keypair.fromPublicKey(address).verify(hash(bytes), decoded.bytes) ? kind : null;
  } catch {
    return null;
  }
}
