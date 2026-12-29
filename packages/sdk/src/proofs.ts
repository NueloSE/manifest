// On-chain ownership proofs: the registry's prove_control(owner, nonce).
//
// The owner signs only the authorization entry for this one call; the
// exchange submits the transaction and pays its fee. This works for any
// account: a normal (G) account signs with its key, and a contract (C)
// account runs its own __check_auth, so passkey and multisig wallets work
// unchanged. Once the call lands, has_proof(owner, nonce) is true for anyone
// who asks, and the registry emits a control_proved event.
//
//   1. buildProveControlEntry: the exchange builds the unsigned entry and
//      keeps it; the wallet gets only the preimage to sign.
//   2. The wallet's signAuthEntry signs the preimage.
//   3. attachProveControlSignature puts the signature into the kept entry,
//      after checking it.
//   4. submitProveControl sends the call from the exchange's account.

import {
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  type Memo,
  TransactionBuilder,
  authorizeEntry,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { buildAuthEntry, buildAuthEntryPreimage, type AuthEntryKind } from "./authEntry.ts";
import { base64ToBytes, decodeSignature } from "./encoding.ts";

export interface ProveControlCall {
  /** The registry contract (C...). */
  contractId: string;
  /** The account proving control (G... or C...). */
  owner: string;
  /** The proof's 32-byte nonce, such as challengeNonce(challenge). */
  nonce: Uint8Array;
}

/** prove_control's arguments, encoded as the contract expects them. */
export function proveControlArgs({ owner, nonce }: Omit<ProveControlCall, "contractId">): xdr.ScVal[] {
  if (nonce.length !== 32) throw new TypeError("nonce must be 32 bytes");
  return [nativeToScVal(owner, { type: "address" }), nativeToScVal(nonce, { type: "bytes" })];
}

/** The prove_control call, as the owner's authorization entry describes it. */
export function proveControlInvocation(call: ProveControlCall): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(call.contractId).toScAddress(),
        functionName: "prove_control",
        args: proveControlArgs(call),
      }),
    ),
    subInvocations: [],
  });
}

export interface BuildProveControlEntryParams extends ProveControlCall {
  /** The ledger before which the owner's signature stays valid. */
  validUntilLedgerSeq: number;
  networkPassphrase: string;
  /**
   * The entry's format. "v2" (CAP-71, the default) binds the owner's address
   * into what the wallet signs; "legacy" is the format from before Protocol 30.
   */
  kind?: AuthEntryKind;
  /** Soroban's replay-protection nonce for the entry. Defaults to a random one. */
  authNonce?: bigint;
}

export interface UnsignedProveControlEntry {
  /** The unsigned entry, base64 XDR. Keep it: the signature goes into this exact entry. */
  entryXdr: string;
  /** What the wallet signs (its signAuthEntry input), base64 XDR. */
  preimageXdr: string;
  validUntilLedgerSeq: number;
  kind: AuthEntryKind;
}

/** Builds the owner's unsigned authorization entry for prove_control, and what their wallet signs. */
export function buildProveControlEntry(params: BuildProveControlEntryParams): UnsignedProveControlEntry {
  const kind = params.kind ?? "v2";
  const shape = {
    address: params.owner,
    invocation: proveControlInvocation(params),
    nonce: params.authNonce ?? randomAuthNonce(),
    kind,
  };
  return {
    entryXdr: buildAuthEntry(shape).toXdr("base64"),
    preimageXdr: buildAuthEntryPreimage({
      ...shape,
      validUntilLedgerSeq: params.validUntilLedgerSeq,
      networkPassphrase: params.networkPassphrase,
    }),
    validUntilLedgerSeq: params.validUntilLedgerSeq,
    kind,
  };
}

/** A random, non-negative i64 for an authorization entry's nonce. */
function randomAuthNonce(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return new DataView(bytes.buffer).getBigInt64(0) & 0x7fff_ffff_ffff_ffffn;
}

export interface AttachSignatureParams {
  /** The unsigned entry, as buildProveControlEntry returned it. */
  entryXdr: string;
  /** The wallet's signature over the entry's preimage, base64 or hex. */
  signature: string;
  validUntilLedgerSeq: number;
  networkPassphrase: string;
}

/**
 * Puts a normal (G) account's signature into its authorization entry.
 * Throws if the signature isn't the entry's address signing this exact
 * entry, expiry and network.
 */
export async function attachProveControlSignature({
  entryXdr,
  signature,
  validUntilLedgerSeq,
  networkPassphrase,
}: AttachSignatureParams): Promise<xdr.SorobanAuthorizationEntry> {
  const bytes = base64ToBytes(entryXdr);
  if (!bytes) throw new TypeError("entryXdr is not valid base64");
  const decoded = decodeSignature(signature);
  if (!decoded) throw new TypeError("signature must be 64 bytes, base64 or hex encoded");
  const entry = xdr.SorobanAuthorizationEntry.fromXdr(bytes);
  // authorizeEntry rebuilds the preimage from the entry and checks the
  // signature against the entry's own address before attaching it.
  return authorizeEntry(entry, async () => decoded.bytes, validUntilLedgerSeq, networkPassphrase);
}

export interface SubmitProveControlParams extends ProveControlCall {
  server: rpc.Server;
  /** The account that submits the call and pays its fee, such as the exchange. */
  source: Keypair;
  /** The owner's signed authorization entry. */
  signedEntry: xdr.SorobanAuthorizationEntry;
  networkPassphrase: string;
}

/** Submits prove_control with the owner's signed entry, paid by `source`. */
export async function submitProveControl({
  server,
  source,
  signedEntry,
  networkPassphrase,
  ...call
}: SubmitProveControlParams): Promise<SubmittedTransaction> {
  const operation = Operation.invokeContractFunction({
    contract: call.contractId,
    function: "prove_control",
    args: proveControlArgs(call),
    auth: [signedEntry],
  });
  return submitTransaction({ server, source, networkPassphrase, operations: [operation] });
}

export interface SubmittedTransaction {
  /** The transaction hash, hex. */
  hash: string;
  /** The ledger the transaction landed in. */
  ledger: number;
}

export interface SubmitTransactionParams {
  server: rpc.Server;
  /** The transaction's source account; it signs and pays the fee. */
  source: Keypair;
  networkPassphrase: string;
  operations: xdr.Operation[];
  /** Extra signers, such as the source accounts of individual operations. */
  signers?: Keypair[];
  memo?: Memo;
  /** The wait before the first resend after a sequence clash; later ones wait longer. Tests set 0. */
  retryDelayMs?: number;
}

/** How many times a transaction is built and sent before a sequence clash counts as a failure. */
export const SEND_ATTEMPTS = 5;

/**
 * Whether the network refused a transaction only because another one from
 * the same account got there first, so building it again with a fresh
 * sequence number can work. When several people run the demo at once, their
 * transactions share the exchange's account.
 *
 *   TRY_AGAIN_LATER    the account already has a transaction waiting in the queue
 *   txBadSeq           that transaction landed and took the sequence number
 *   txInsufficientFee  it's waiting with the same sequence number, and replacing
 *                      it would take a fee ten times as high
 */
export function isSequenceClash(sent: rpc.Api.SendTransactionResponse): boolean {
  if (sent.status === "TRY_AGAIN_LATER") return true;
  const code = sent.status === "ERROR" ? sent.errorResult?.result.type : undefined;
  return code === "txBadSeq" || code === "txInsufficientFee";
}

/** Stellar's RPC stayed busy through every attempt of a call. */
export class RpcBusyError extends Error {
  constructor() {
    super("Stellar testnet's RPC is busy right now. Try again in a moment.");
    this.name = "RpcBusyError";
  }
}

/**
 * Whether an RPC call failed only because the server was busy, so the same
 * call can work a moment later. Testnet's RPC answers "preflight queue full;
 * retry later" (JSON-RPC error -32004) when too many simulations wait, and
 * its gateway can answer 429 or 503.
 */
export function isBusyRpc(error: unknown): boolean {
  if (error instanceof RpcBusyError) return true;
  if (typeof error !== "object" || error === null) return false;
  const e = error as { code?: unknown; message?: unknown; response?: { status?: unknown } };
  if (e.code === -32004) return true;
  if (e.response?.status === 429 || e.response?.status === 503) return true;
  return typeof e.message === "string" && /retry later|queue full|too many requests/i.test(e.message);
}

/**
 * Runs an RPC call that changes nothing on-chain (a read, a simulation or a
 * poll), and runs it again while the RPC is busy, up to SEND_ATTEMPTS times
 * with growing pauses; then throws RpcBusyError. Never wrap a send in it: a
 * send that seemed to fail may still land.
 */
export async function whileBusy<T>(call: () => Promise<T>, retryDelayMs = 1500): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      // An inner call already retried; don't multiply the waits.
      if (error instanceof RpcBusyError || !isBusyRpc(error)) throw error;
      if (attempt >= SEND_ATTEMPTS) throw new RpcBusyError();
      await sleep(retryDelayMs * attempt + Math.random() * retryDelayMs);
    }
  }
}

/**
 * Builds, simulates (for contract calls), signs and sends a transaction
 * through RPC, then waits for it to land. If another transaction from the
 * same account got in first, it builds it again with a fresh sequence number
 * and resends it, up to SEND_ATTEMPTS times. While the RPC is busy, it asks
 * again before the send, never for the send itself. Throws with the reason
 * when it doesn't succeed.
 */
export async function submitTransaction({
  server,
  source,
  networkPassphrase,
  operations,
  signers = [],
  memo,
  retryDelayMs = 1500,
}: SubmitTransactionParams): Promise<SubmittedTransaction> {
  // Contract calls need simulation for their footprint and resource fee.
  // prepareTransaction keeps auth entries that are already signed.
  const isContractCall = operations.some((op) => op.body.type === "invokeHostFunction");

  let sent: rpc.Api.SendTransactionResponse;
  for (let attempt = 1; ; attempt++) {
    // The account is read each time, for its current sequence number.
    const account = await whileBusy(() => server.getAccount(source.publicKey()), retryDelayMs);
    const builder = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase }).setTimeout(120);
    for (const operation of operations) builder.addOperation(operation);
    if (memo) builder.addMemo(memo);
    const built = builder.build();
    const tx = isContractCall ? await whileBusy(() => server.prepareTransaction(built), retryDelayMs) : built;
    tx.sign(source, ...signers);

    sent = await server.sendTransaction(tx);
    if (sent.status === "PENDING" || sent.status === "DUPLICATE") break;
    if (!isSequenceClash(sent) || attempt >= SEND_ATTEMPTS) {
      const detail = sent.errorResult ? ` (${sent.errorResult.result.type})` : "";
      throw new Error(`The network refused the transaction: ${sent.status}${detail}`);
    }
    // A ledger closes about every 5 seconds; waiting longer each time, with
    // a random part, keeps two senders from clashing again in step.
    await sleep(retryDelayMs * attempt + Math.random() * retryDelayMs);
  }
  const hash = sent.hash;
  const final = await whileBusy(() => server.pollTransaction(hash, { attempts: 30 }), retryDelayMs);
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Transaction ${sent.hash} did not succeed: ${final.status}`);
  }
  return { hash: sent.hash, ledger: final.ledger };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
