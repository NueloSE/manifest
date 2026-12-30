// Payout proofs: ownership proofs for anyone who pays out, not only exchanges.
//
// A payer, such as a prize fund, a payroll or a grant program, asks a payee
// to prove control of the wallet they gave before paying it. The request is
// an ordinary ownership challenge: the payer's own ID goes in `exchange`,
// which names whoever asks, and the payout's ID in `transfer_id`. Nothing
// needs a server or a registration:
//
//   - the payee proves on-chain by sending prove_control(owner, nonce) from
//     their own account, which pays the fee, or signs the challenge as a
//     SEP-53 message, for free;
//   - the payer checks from the challenge alone: the registry holds a proof
//     for its nonce, made before the challenge expired, or the signature is
//     the owner's;
//   - then the payer pays, with the payout ID as the memo ID.
//
// Payouts here are in XLM, to normal (G) accounts: a contract account can't
// send a transaction or sign a message itself.

import {
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  Memo,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { canonicalJson } from "./canonical.ts";
import { challengeNonce, parseChallenge, verifyChallengeSignature, type OwnershipChallenge } from "./challenge.ts";
import { base64ToBytes, bytesToBase64, bytesToHex } from "./encoding.ts";
import { proveControlArgs, whileBusy, type SubmittedTransaction } from "./proofs.ts";

/** What payouts are paid in. */
export const PAYOUT_ASSET = "XLM";

/** The least a payment can be when it opens the payee's account: testnet's minimum balance, 1 XLM. */
export const MIN_OPENING_BALANCE_STROOPS = 10_000_000n;

/** The longest request link this module reads, so a pasted page can't hang the parser. */
const MAX_ENCODED_LENGTH = 2048;

/** A new payout ID: a random u64 other than 0, in decimal. */
export function newPayoutId(): string {
  const bytes = new Uint8Array(8);
  for (;;) {
    crypto.getRandomValues(bytes);
    const id = bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
    if (id !== 0n) return id.toString();
  }
}

export interface PayoutRequestParams {
  /** Who asks and pays, as an ID: 1 to 32 letters, digits or underscores, such as "prize_fund". */
  payer: string;
  /** The payee's wallet, a normal Stellar account (G...). */
  owner: string;
  /** The payout in XLM, such as "100" or "12.5". */
  amount: string;
  /** When the request stops being valid, in seconds since the Unix epoch. */
  expiresAt: number;
  /** The payout's ID; a new random one when left out. */
  payoutId?: string;
}

/** A payout request: an ownership challenge in XLM, to a normal account. Throws a TypeError for a bad field. */
export function createPayoutRequest({ payer, owner, amount, expiresAt, payoutId }: PayoutRequestParams): OwnershipChallenge {
  return parsePayoutRequest({
    exchange: payer,
    transfer_id: payoutId ?? newPayoutId(),
    owner,
    amount,
    asset: PAYOUT_ASSET,
    expires_at: expiresAt,
  });
}

/** Checks that a value is a payout request and returns its six fields. Throws a TypeError naming what's wrong. */
export function parsePayoutRequest(value: unknown): OwnershipChallenge {
  const challenge = parseChallenge(value);
  if (challenge.asset !== PAYOUT_ASSET) throw new TypeError(`a payout request is in ${PAYOUT_ASSET}`);
  if (!StrKey.isValidEd25519PublicKey(challenge.owner)) {
    throw new TypeError("the payee's wallet must be a normal Stellar account (G...)");
  }
  return challenge;
}

/** The request as URL-safe text: base64url of its canonical JSON. */
export function encodePayoutRequest(challenge: OwnershipChallenge): string {
  const json = canonicalJson(parsePayoutRequest(challenge));
  return bytesToBase64(new TextEncoder().encode(json)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Reads a request from encodePayoutRequest's text. Throws a TypeError when it isn't one. */
export function decodePayoutRequest(text: string): OwnershipChallenge {
  if (text.length === 0 || text.length > MAX_ENCODED_LENGTH || !/^[A-Za-z0-9_-]+$/.test(text)) {
    throw new TypeError("this isn't a payout request link");
  }
  const padded = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  const bytes = base64ToBytes(padded);
  if (!bytes) throw new TypeError("this isn't a payout request link");
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new TypeError("this isn't a payout request link");
  }
  return parsePayoutRequest(value);
}

/**
 * The ledger key of a proof in the registry's storage: the persistent entry
 * DataKey::Proof(owner, nonce), whose value is the ledger time of the proof.
 * The registry has no getter for that time yet, so a checker reads the entry.
 */
export function proofLedgerKey(registryId: string, owner: string, nonce: Uint8Array): xdr.LedgerKey {
  if (nonce.length !== 32) throw new TypeError("nonce must be 32 bytes");
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(registryId).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol("Proof"),
        nativeToScVal(owner, { type: "address" }),
        nativeToScVal(nonce, { type: "bytes" }),
      ]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

/** When `owner` proved control for `nonce`, in seconds since the Unix epoch, or null when it hasn't. */
export async function proofTime(
  server: rpc.Server,
  registryId: string,
  owner: string,
  nonce: Uint8Array,
): Promise<number | null> {
  const { entries } = await whileBusy(() => server.getLedgerEntries(proofLedgerKey(registryId, owner, nonce)));
  const data = entries[0]?.val;
  if (data?.type !== "contractData") return null;
  const value: unknown = scValToNative(data.contractData.val);
  return typeof value === "bigint" ? Number(value) : null;
}

export type PayoutProofCheck =
  | { ok: true; method: "onchain"; provedAt: number }
  | { ok: true; method: "message" }
  | {
      ok: false;
      /**
       * no_proof: the registry holds no proof for this request.
       * too_late: the proof landed after the request expired.
       * expired: a signed message checked after the request expired.
       * bad_signature: the signature isn't the payee's, for this request.
       * not_a_normal_account: a contract account can't sign a message.
       */
      reason: "no_proof" | "too_late" | "expired" | "bad_signature" | "not_a_normal_account";
    };

export interface CheckPayoutProofParams {
  server: rpc.Server;
  registryId: string;
  challenge: OwnershipChallenge;
  /** The payee's SEP-53 signature, for a signed-message proof; leave out to check the registry. */
  signature?: string;
  /** Seconds since the Unix epoch. Defaults to the current time. */
  now?: number;
}

/**
 * Checks a payout proof from the request alone. With a signature, it checks
 * the payee's signed message, which must arrive before the request expires.
 * Without one, it asks the registry for a proof of the request's nonce and
 * checks that it landed before the request expired.
 */
export async function checkPayoutProof({
  server,
  registryId,
  challenge,
  signature,
  now,
}: CheckPayoutProofParams): Promise<PayoutProofCheck> {
  const request = parsePayoutRequest(challenge);
  if (signature !== undefined) {
    const result = verifyChallengeSignature({ challenge: request, signature, now });
    return result.ok ? { ok: true, method: "message" } : { ok: false, reason: result.reason };
  }
  const provedAt = await proofTime(server, registryId, request.owner, challengeNonce(request));
  if (provedAt === null) return { ok: false, reason: "no_proof" };
  if (provedAt >= request.expires_at) return { ok: false, reason: "too_late" };
  return { ok: true, method: "onchain", provedAt };
}

/** The payee's own prove_control call: sent from the payee's account, whose signature authorizes it. */
export function proveControlOperation(registryId: string, owner: string, nonce: Uint8Array): xdr.Operation {
  return Operation.invokeContractFunction({
    contract: registryId,
    function: "prove_control",
    args: proveControlArgs({ owner, nonce }),
  });
}

/** Thrown when an account a transaction needs isn't on the network yet. */
export class AccountMissingError extends Error {
  /** The missing account (G...). */
  readonly account: string;

  constructor(account: string) {
    super(`The account ${account} isn't on the network yet.`);
    this.name = "AccountMissingError";
    this.account = account;
  }
}

/** Whether an account exists on the network. */
export async function accountExists(server: rpc.Server, account: string): Promise<boolean> {
  const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(account).xdrAccountId() }));
  const { entries } = await whileBusy(() => server.getLedgerEntries(key));
  return entries.length > 0;
}

/**
 * The payout's operation: a payment in XLM, or, when the payee's account
 * isn't on the network yet, the payment that opens it, which takes at least
 * 1 XLM.
 */
export async function payoutOperation(
  server: rpc.Server,
  challenge: OwnershipChallenge,
): Promise<{ operation: xdr.Operation; opensAccount: boolean }> {
  const request = parsePayoutRequest(challenge);
  if (await accountExists(server, request.owner)) {
    return {
      operation: Operation.payment({ destination: request.owner, asset: Asset.native(), amount: request.amount }),
      opensAccount: false,
    };
  }
  if (toStroops(request.amount) < MIN_OPENING_BALANCE_STROOPS) {
    throw new RangeError(
      "The payee's wallet isn't on the network yet, and opening it takes a payment of at least 1 XLM.",
    );
  }
  return {
    operation: Operation.createAccount({ destination: request.owner, startingBalance: request.amount }),
    opensAccount: true,
  };
}

/** The payout's memo: its ID as a memo ID, as a withdrawal's payment carries its transfer ID. */
export function payoutMemo(challenge: OwnershipChallenge): Memo {
  return Memo.id(challenge.transfer_id);
}

/** Signs a transaction's XDR and returns the signed XDR, as a wallet does. */
export type SignTransactionXdr = (transactionXdr: string) => Promise<string>;

export interface SendSignedParams {
  server: rpc.Server;
  /** The transaction's source account (G...), which signs and pays the fee. */
  source: string;
  networkPassphrase: string;
  operations: xdr.Operation[];
  memo?: Memo;
  /** The source account's signer: a wallet, or a key held in the browser. */
  sign: SignTransactionXdr;
}

/**
 * Builds a transaction from `source`, simulates it if it calls a contract,
 * has the wallet sign it, sends it and waits for it to land. Throws an
 * AccountMissingError when the source account isn't on the network.
 */
export async function sendSigned({
  server,
  source,
  networkPassphrase,
  operations,
  memo,
  sign,
}: SendSignedParams): Promise<SubmittedTransaction> {
  if (!(await accountExists(server, source))) throw new AccountMissingError(source);
  const account = await whileBusy(() => server.getAccount(source));
  const builder = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase }).setTimeout(300);
  for (const operation of operations) builder.addOperation(operation);
  if (memo) builder.addMemo(memo);
  const built = builder.build();
  const isContractCall = operations.some((op) => op.body.type === "invokeHostFunction");
  const prepared = isContractCall ? await whileBusy(() => server.prepareTransaction(built)) : built;

  const signed = TransactionBuilder.fromXDR(await sign(prepared.toXDR()), networkPassphrase);
  if (!(signed instanceof Transaction) || bytesToHex(signed.hash()) !== bytesToHex(prepared.hash())) {
    throw new Error("The wallet signed a different transaction from the one it was given.");
  }
  const sent = await server.sendTransaction(signed);
  if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
    const detail = sent.errorResult ? ` (${sent.errorResult.result.type})` : "";
    throw new Error(`The network refused the transaction: ${sent.status}${detail}`);
  }
  const final = await whileBusy(() => server.pollTransaction(sent.hash, { attempts: 30 }));
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Transaction ${sent.hash} did not succeed: ${final.status}`);
  }
  return { hash: sent.hash, ledger: final.ledger };
}

/** A decimal XLM amount in stroops (1 XLM = 10,000,000 stroops). */
function toStroops(amount: string): bigint {
  const [whole = "0", fraction = ""] = amount.split(".");
  return BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0"));
}
