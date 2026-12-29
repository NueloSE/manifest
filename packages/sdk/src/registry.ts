// Read-only questions for the registry contract. Each one simulates a call,
// so it needs no keys and costs nothing.

import { challengeNonce, type OwnershipChallenge } from "./challenge.ts";
import type { Client as RegistryClient } from "./generated/registry/index.ts";

/**
 * The registry ID of the exchange that `account` belongs to, or null when no
 * exchange has linked it, as for a self-hosted wallet.
 */
export async function vaspOf(registry: RegistryClient, account: string): Promise<string | null> {
  const { result } = await registry.vasp_of({ account });
  return result ?? null;
}

/** Whether `owner` has proved control for `nonce` with prove_control. */
export async function hasProof(registry: RegistryClient, owner: string, nonce: Uint8Array): Promise<boolean> {
  const { result } = await registry.has_proof({ owner, nonce });
  return result;
}

/**
 * Checks a proof from its challenge alone: recomputes the nonce and asks the
 * registry whether the owner proved control for it. An auditor needs only
 * the challenge, not the exchange's word.
 */
export function hasOnchainProof(registry: RegistryClient, challenge: OwnershipChallenge): Promise<boolean> {
  return hasProof(registry, challenge.owner, challengeNonce(challenge));
}
