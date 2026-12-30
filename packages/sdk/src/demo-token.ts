// The demo token (contracts/demo-token): a SEP-41 token that pays from one
// exchange to another only for a transfer the registry shows as accepted.
// Such a payment names its transfer in a muxed destination: the receiving
// exchange's account (G...) with the transfer ID as the muxed ID, an M...
// address. A Soroban transaction can't carry a memo, so this is how the
// payment carries the transfer ID.

import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  MuxedAccount,
  Operation,
  StrKey,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Keypair,
} from "@stellar/stellar-sdk";
import { deployedContractAddress } from "./contract-address.ts";
import { hexToBytes } from "./encoding.ts";
import { submitTransaction, whileBusy, type SubmittedTransaction } from "./proofs.ts";

/** What the token calls itself on-chain. Its amounts have 7 decimals, as Stellar's do. */
export const DEMO_TOKEN = { name: "Travel Rule euro (demo)", symbol: "TREUR", decimals: 7 } as const;

/** The token's contract errors by name, as `Error(Contract, #n)` reports them. */
export const DEMO_TOKEN_ERRORS = {
  NegativeAmount: 1,
  InsufficientBalance: 2,
  InsufficientAllowance: 3,
  PastExpiration: 4,
  /** A payment between exchanges that names no transfer. */
  NoTransferId: 5,
  /** The registry doesn't show the transfer as accepted. */
  NotCleared: 6,
  /** The registry's transfer is between other exchanges. */
  WrongExchanges: 7,
  /** The transfer was already paid in this token. */
  AlreadyPaid: 8,
} as const;

/** The salt the token is deployed with: one token per registry, so each setup gets its own. */
export function demoTokenSalt(registryId: string): Uint8Array {
  return Uint8Array.from(hash(new TextEncoder().encode(`manifest demo token for ${registryId}`)));
}

export interface DemoTokenParams {
  /** The token's admin, who deploys it and mints: in the demo, DEMOEUR's issuer (G...). */
  admin: string;
  /** The registry whose transfers the token checks (C...). */
  registryId: string;
  networkPassphrase: string;
}

/** Where the admin's token for this registry is, deployed or not. */
export function demoTokenAddress({ admin, registryId, networkPassphrase }: DemoTokenParams): string {
  return deployedContractAddress({ deployer: admin, salt: demoTokenSalt(registryId), networkPassphrase });
}

/** Deploys the token for a registry. The admin pays, and becomes the token's admin. */
export async function deployDemoToken({
  server,
  admin,
  registryId,
  networkPassphrase,
  wasmHash,
}: Omit<DemoTokenParams, "admin"> & {
  server: rpc.Server;
  admin: Keypair;
  /** The hash of the token's code, already on the network. */
  wasmHash: string;
}): Promise<SubmittedTransaction & { address: string }> {
  const code = hexToBytes(wasmHash);
  if (!code || code.length !== 32) throw new TypeError("wasmHash must be 32 bytes, hex encoded");
  const operation = Operation.createCustomContract({
    address: Address.fromString(admin.publicKey()),
    wasmHash: code,
    salt: demoTokenSalt(registryId),
    constructorArgs: [
      nativeToScVal(admin.publicKey(), { type: "address" }),
      nativeToScVal(registryId, { type: "address" }),
      nativeToScVal(DEMO_TOKEN.decimals, { type: "u32" }),
      nativeToScVal(DEMO_TOKEN.name, { type: "string" }),
      nativeToScVal(DEMO_TOKEN.symbol, { type: "string" }),
    ],
  });
  const sent = await submitTransaction({ server, source: admin, networkPassphrase, operations: [operation] });
  return { ...sent, address: demoTokenAddress({ admin: admin.publicKey(), registryId, networkPassphrase }) };
}

/** An account's muxed address with this ID (M...): the account, with the transfer ID attached. */
export function muxedAddress(account: string, id: string | bigint): string {
  return new MuxedAccount(new Account(account, "0"), String(id)).accountId();
}

/** The account and ID inside a muxed address, or null for any other address. */
export function parseMuxedAddress(address: string): { account: string; id: string } | null {
  if (!StrKey.isValidMed25519PublicKey(address)) return null;
  const muxed = MuxedAccount.fromAddress(address, "0");
  return { account: muxed.baseAccount().accountId(), id: muxed.id() };
}

/**
 * A call to the token's transfer(from, to, amount). With a transfer ID, `to`
 * becomes the muxed address that names it, as a payment between exchanges
 * must. `amount` is in stroops: 1 TREUR is 10,000,000.
 */
export function demoTokenTransfer({
  token,
  from,
  to,
  transferId,
  amount,
}: {
  token: string;
  from: string;
  to: string;
  transferId?: string;
  amount: bigint;
}): xdr.Operation {
  return Operation.invokeContractFunction({
    contract: token,
    function: "transfer",
    args: [
      nativeToScVal(from, { type: "address" }),
      nativeToScVal(transferId === undefined ? to : muxedAddress(to, transferId), { type: "address" }),
      nativeToScVal(amount, { type: "i128" }),
    ],
  });
}

/** A transfer call on a token, decoded from a transaction's operation. */
export interface TokenTransferCall {
  token: string;
  from: string;
  /** The account paid, without the muxed ID. */
  to: string;
  /** The muxed ID the payment named, or null when it went to a plain address. */
  muxedId: string | null;
  /** In stroops. */
  amount: bigint;
}

/** The transfer(from, to, amount) call an operation makes on a token, or null when it makes none. */
export function tokenTransferCall(operation: { type: string; func?: xdr.HostFunction }): TokenTransferCall | null {
  if (operation.type !== "invokeHostFunction" || operation.func?.type !== "hostFunctionTypeInvokeContract") return null;
  const call = operation.func.invokeContract;
  if (call.functionName.toString() !== "transfer" || call.args.length !== 3) return null;
  const [from, to, amount] = call.args.map((arg) => scValToNative(arg) as unknown);
  if (typeof from !== "string" || typeof to !== "string" || typeof amount !== "bigint") return null;
  const muxed = parseMuxedAddress(to);
  return {
    token: Address.fromScAddress(call.contractAddress).toString(),
    from,
    to: muxed?.account ?? to,
    muxedId: muxed?.id ?? null,
    amount,
  };
}

/**
 * Stands in as the source of read-only simulations, which need an account
 * but never send: the same all-zero account the SDK's contract client uses.
 */
const NOBODY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

/** Simulates a read-only call on a contract and returns its value. Costs nothing and needs no keys. */
export async function readContract(
  server: rpc.Server,
  networkPassphrase: string,
  contract: string,
  fn: string,
  ...args: xdr.ScVal[]
): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(NOBODY, "0"), { fee: BASE_FEE, networkPassphrase })
    .addOperation(new Contract(contract).call(fn, ...args))
    .setTimeout(30)
    .build();
  const simulated = await whileBusy(() => server.simulateTransaction(tx));
  if (!rpc.Api.isSimulationSuccess(simulated) || !simulated.result) {
    const reason = rpc.Api.isSimulationError(simulated) ? simulated.error : "no result";
    throw new Error(`Reading ${fn} on ${contract} failed: ${reason}`);
  }
  return scValToNative(simulated.result.retval);
}

/** Whether the token paid this transfer from one exchange to another. */
export async function demoTokenPaid(
  server: rpc.Server,
  networkPassphrase: string,
  token: string,
  transferId: string,
): Promise<boolean> {
  return (await readContract(server, networkPassphrase, token, "paid", nativeToScVal(BigInt(transferId), { type: "u64" }))) === true;
}

/** An address's balance of a token, in stroops. */
export async function tokenBalance(
  server: rpc.Server,
  networkPassphrase: string,
  token: string,
  holder: string,
): Promise<bigint> {
  const value = await readContract(server, networkPassphrase, token, "balance", nativeToScVal(holder, { type: "address" }));
  if (typeof value !== "bigint") throw new Error(`balance on ${token} answered ${String(value)}`);
  return value;
}
