// Ownership challenges: what a customer signs to prove they control a wallet.
//
// An exchange ties each proof to one withdrawal. The challenge names the
// exchange, the transfer, the wallet, the amount and an expiry, and its
// nonce is SHA-256 of the challenge's canonical JSON. The customer proves
// control in one of two ways:
//
//   - signs challengeMessage(challenge) as a SEP-53 message (normal G
//     accounts; free and off-chain), checked by verifyChallengeSignature; or
//   - authorizes the registry's prove_control(owner, nonce) call (any
//     account, smart accounts included; see proofs.ts), after which anyone
//     can read has_proof(owner, nonce) on-chain.
//
// Anyone holding the challenge can recompute its nonce, so an auditor can
// check a proof without trusting the exchange.

import { StrKey } from "@stellar/stellar-sdk";
import { canonicalJson, sha256 } from "./canonical.ts";
import { bytesToHex } from "./encoding.ts";
import { verifySep53Message } from "./sep53.ts";

/** One withdrawal's ownership challenge. Field names are the JSON that gets hashed. */
export interface OwnershipChallenge {
  /** The exchange asking, by its registry ID, such as "exchange_a". */
  exchange: string;
  /** The withdrawal's transfer ID, a u64 in decimal. Its payment carries the same ID as memo. */
  transfer_id: string;
  /** The wallet being proved: a normal (G) or contract (C) account. */
  owner: string;
  /** The amount withdrawn, in decimal, such as "1500.00". */
  amount: string;
  /** What the amount is in: a currency code such as "EUR", or a Stellar asset as CODE:ISSUER. */
  asset: string;
  /** When the challenge stops being valid, in whole seconds since the Unix epoch. */
  expires_at: number;
}

const U64_MAX = 2n ** 64n - 1n;

/**
 * Checks that a value is a well-formed challenge and returns exactly its six
 * fields, so extra properties never reach a hash. Throws a TypeError naming
 * the first bad field.
 */
export function parseChallenge(value: unknown): OwnershipChallenge {
  if (typeof value !== "object" || value === null) throw new TypeError("challenge must be an object");
  const v = value as Record<string, unknown>;

  const exchange = v.exchange;
  if (typeof exchange !== "string" || !/^[A-Za-z0-9_]{1,32}$/.test(exchange)) {
    throw new TypeError("exchange must be a registry ID: 1 to 32 letters, digits or underscores");
  }
  const transferId = v.transfer_id;
  if (typeof transferId !== "string" || !isU64(transferId)) {
    throw new TypeError("transfer_id must be a u64 in decimal, without leading zeros");
  }
  const owner = v.owner;
  if (typeof owner !== "string" || !(StrKey.isValidEd25519PublicKey(owner) || StrKey.isValidContract(owner))) {
    throw new TypeError("owner must be a Stellar account (G...) or contract (C...) address");
  }
  const amount = v.amount;
  if (typeof amount !== "string" || !/^(0|[1-9]\d{0,17})(\.\d{1,7})?$/.test(amount) || !/[1-9]/.test(amount)) {
    throw new TypeError("amount must be a positive decimal such as 1500.00, with at most 7 decimals");
  }
  const asset = v.asset;
  if (typeof asset !== "string" || !/^[A-Za-z0-9]{1,12}(:G[A-Z2-7]{55})?$/.test(asset)) {
    throw new TypeError("asset must be a code such as EUR, or CODE:ISSUER");
  }
  const expiresAt = v.expires_at;
  if (typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
    throw new TypeError("expires_at must be a whole number of seconds since the Unix epoch");
  }

  return { exchange, transfer_id: transferId, owner, amount, asset, expires_at: expiresAt };
}

function isU64(value: string): boolean {
  return /^(0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= U64_MAX;
}

/** The challenge's nonce: SHA-256 of its canonical JSON. 32 bytes. */
export function challengeNonce(challenge: OwnershipChallenge): Uint8Array {
  return sha256(canonicalJson(parseChallenge(challenge)));
}

/**
 * The readable text a customer signs for the message method. Every field is
 * in it, so the wallet shows exactly what is being proved, and the verifier
 * rebuilds the same text from the challenge alone.
 */
export function challengeMessage(challenge: OwnershipChallenge): string {
  const c = parseChallenge(challenge);
  const expires = new Date(c.expires_at * 1000).toISOString().replace(".000Z", "Z");
  return [
    "Manifest ownership proof",
    "",
    "I control this Stellar account:",
    c.owner,
    "",
    `Exchange: ${c.exchange}`,
    `Withdrawal: ${c.amount} ${c.asset}`,
    `Transfer ID: ${c.transfer_id}`,
    `Expires: ${expires}`,
    `Nonce: ${bytesToHex(challengeNonce(c))}`,
    "",
    "Signing this moves no funds.",
  ].join("\n");
}

/** Whether the challenge has expired at `now` (seconds since the Unix epoch). */
export function isChallengeExpired(challenge: OwnershipChallenge, now = unixNow()): boolean {
  return now >= challenge.expires_at;
}

export type ChallengeSignatureCheck =
  | { ok: true; nonce: Uint8Array }
  | {
      ok: false;
      /**
       * expired: too late, ask for a new challenge.
       * not_a_normal_account: a contract (C) account can't sign messages; use prove_control.
       * bad_signature: the signature doesn't match this challenge and account.
       */
      reason: "expired" | "not_a_normal_account" | "bad_signature";
    };

export interface VerifyChallengeSignatureParams {
  challenge: OwnershipChallenge;
  /** The wallet's SEP-53 signature over challengeMessage(challenge), base64 or hex. */
  signature: string;
  /** Seconds since the Unix epoch. Defaults to the current time. */
  now?: number;
}

/**
 * Checks a signed-message proof: the challenge hasn't expired, and the
 * signature is the owner's SEP-53 signature over the challenge's message.
 * Never throws for a bad signature; throws only for a malformed challenge.
 */
export function verifyChallengeSignature({
  challenge,
  signature,
  now = unixNow(),
}: VerifyChallengeSignatureParams): ChallengeSignatureCheck {
  const c = parseChallenge(challenge);
  if (isChallengeExpired(c, now)) return { ok: false, reason: "expired" };
  if (!StrKey.isValidEd25519PublicKey(c.owner)) return { ok: false, reason: "not_a_normal_account" };
  const valid = verifySep53Message({ address: c.owner, message: challengeMessage(c), signature });
  return valid ? { ok: true, nonce: challengeNonce(c) } : { ok: false, reason: "bad_signature" };
}

function unixNow(): number {
  return Math.floor(Date.now() / 1000);
}
