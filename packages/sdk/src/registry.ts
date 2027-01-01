// Read-only questions for the registry contract. Each one simulates a call,
// so it needs no keys and costs nothing, and asks again while the RPC is busy.

import { challengeNonce, type OwnershipChallenge } from "./challenge.ts";
import { whileBusy } from "./proofs.ts";
import type { Client as RegistryClient, TransferRecord, Vasp } from "./generated/registry/index.ts";

/**
 * The registry ID of the exchange that `account` belongs to, or null when no
 * exchange has linked it, as for a self-hosted wallet.
 */
export async function vaspOf(registry: RegistryClient, account: string): Promise<string | null> {
  const { result } = await whileBusy(() => registry.vasp_of({ account }));
  return result ?? null;
}

/** Whether `owner` has proved control for `nonce` with prove_control. */
export async function hasProof(registry: RegistryClient, owner: string, nonce: Uint8Array): Promise<boolean> {
  const { result } = await whileBusy(() => registry.has_proof({ owner, nonce }));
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

/** The exchange registered under `id`, or null when none is. */
export async function getVasp(registry: RegistryClient, id: string): Promise<Vasp | null> {
  try {
    const { result } = await whileBusy(() => registry.get_vasp({ id }));
    if (result.isOk()) return result.unwrap();
    if (isRegistryError(registry, result.unwrapErr(), "UnknownVasp")) return null;
    throw new Error(`The registry answered ${result.unwrapErr().message} for exchange ${id}`);
  } catch (error) {
    if (isContractError(error, 3)) return null; // UnknownVasp
    throw error;
  }
}

/** The transfer committed under `transferId`, or null when none is. */
export async function getTransfer(registry: RegistryClient, transferId: bigint | string): Promise<TransferRecord | null> {
  try {
    const { result } = await whileBusy(() => registry.get_transfer({ transfer_id: BigInt(transferId) }));
    if (result.isOk()) return result.unwrap();
    if (isRegistryError(registry, result.unwrapErr(), "NotFound")) return null;
    throw new Error(`The registry answered ${result.unwrapErr().message} for transfer ${transferId}`);
  } catch (error) {
    if (isContractError(error, 1)) return null; // NotFound
    throw error;
  }
}

/** Whether the receiving exchange accepted the transfer on-chain, so the sender may pay. */
export async function isCleared(registry: RegistryClient, transferId: bigint | string): Promise<boolean> {
  const { result } = await whileBusy(() => registry.is_cleared({ transfer_id: BigInt(transferId) }));
  return result;
}

/**
 * Whether an error the registry returned as a result is its error `name`. The
 * Stellar SDK reports such an error by the contract's description of it, such
 * as "No exchange is registered under this ID.", so that counts as well as the
 * name.
 */
function isRegistryError(registry: RegistryClient, error: { message: string }, name: string): boolean {
  if (error.message === name) return true;
  const found = registry.spec.errorCases().find((c) => c.name.toString() === name);
  return found !== undefined && found.doc.toString() === error.message;
}

/** Whether a failed simulation was the contract returning error `code`. */
export function isContractError(error: unknown, code: number): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return new RegExp(`Error\\(Contract, #${code}\\)`).test(text);
}
