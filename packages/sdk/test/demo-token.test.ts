import { describe, expect, it } from "vitest";
import {
  Account,
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  DEMO_TOKEN,
  bytesToHex,
  demoTokenAddress,
  demoTokenPaid,
  demoTokenSalt,
  demoTokenTransfer,
  deployDemoToken,
  deployedContractAddress,
  muxedAddress,
  parseMuxedAddress,
  passkeyWalletAddress,
  passkeyWalletSalt,
  readContract,
  tokenBalance,
  tokenTransferCall,
} from "../src/index.ts";

const networkPassphrase = Networks.TESTNET;
const registryId = Asset.native().contractId(networkPassphrase);
const token = StrKey.encodeContract(new Uint8Array(32).fill(9));
const U64_MAX = "18446744073709551615";

/** A contract call's address, function and arguments; throws for any other host function. */
function invokeContractOf(fn: xdr.HostFunction) {
  if (fn.type !== "hostFunctionTypeInvokeContract") throw new Error(`not a contract call: ${fn.type}`);
  return fn.invokeContract;
}

/** An operation as it reads back from a transaction's XDR, the way chain.ts reads payments. */
function roundTrip(operation: xdr.Operation) {
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), { fee: "100", networkPassphrase })
    .addOperation(operation)
    .setTimeout(30)
    .build();
  const parsed = TransactionBuilder.fromXDR(tx.toXDR(), networkPassphrase) as Transaction;
  return parsed.operations[0]!;
}

describe("the token's address", () => {
  const admin = Keypair.random().publicKey();

  it("is the admin's contract with the registry's salt, so each registry gets its own token", () => {
    const address = demoTokenAddress({ admin, registryId, networkPassphrase });
    expect(StrKey.isValidContract(address)).toBe(true);
    expect(address).toBe(deployedContractAddress({ deployer: admin, salt: demoTokenSalt(registryId), networkPassphrase }));
    expect(demoTokenAddress({ admin, registryId, networkPassphrase })).toBe(address);

    const otherRegistry = StrKey.encodeContract(new Uint8Array(32).fill(1));
    expect(demoTokenAddress({ admin, registryId: otherRegistry, networkPassphrase })).not.toBe(address);
    expect(demoTokenAddress({ admin: Keypair.random().publicKey(), registryId, networkPassphrase })).not.toBe(address);
    expect(demoTokenAddress({ admin, registryId, networkPassphrase: Networks.PUBLIC })).not.toBe(address);
  });

  it("is derived the way the passkey wallet's is", () => {
    const publicKey = new Uint8Array(65).fill(4);
    expect(passkeyWalletAddress({ deployer: admin, publicKey, networkPassphrase })).toBe(
      deployedContractAddress({ deployer: admin, salt: passkeyWalletSalt(publicKey), networkPassphrase }),
    );
  });
});

describe("muxed addresses", () => {
  const account = Keypair.random().publicKey();

  it("carry the account and the ID, up to the largest u64", () => {
    for (const id of ["0", "42", U64_MAX]) {
      const address = muxedAddress(account, id);
      expect(address).toMatch(/^M/);
      expect(parseMuxedAddress(address)).toEqual({ account, id });
    }
    expect(muxedAddress(account, 7n)).toBe(muxedAddress(account, "7"));
  });

  it("aren't G or C addresses", () => {
    expect(parseMuxedAddress(account)).toBeNull();
    expect(parseMuxedAddress(token)).toBeNull();
    expect(parseMuxedAddress("not an address")).toBeNull();
  });
});

describe("a transfer call", () => {
  const from = Keypair.random().publicKey();
  const to = Keypair.random().publicKey();

  it("names the transfer in a muxed destination", () => {
    const operation = demoTokenTransfer({ token, from, to, transferId: U64_MAX, amount: 15_000_000_000n });
    if (operation.body.type !== "invokeHostFunction") throw new Error(`not a host function: ${operation.body.type}`);
    const [, destination] = invokeContractOf(operation.body.invokeHostFunctionOp.hostFunction).args;
    expect(destination?.type === "scvAddress" && destination.address.type).toBe("scAddressTypeMuxedAccount");

    expect(tokenTransferCall(roundTrip(operation))).toEqual({
      token,
      from,
      to,
      muxedId: U64_MAX,
      amount: 15_000_000_000n,
    });
  });

  it("goes to the plain account without a transfer ID", () => {
    const operation = demoTokenTransfer({ token, from, to, amount: 1n });
    expect(tokenTransferCall(roundTrip(operation))).toEqual({ token, from, to, muxedId: null, amount: 1n });
  });

  it("isn't read into other operations", () => {
    const payment = Operation.payment({ destination: to, asset: Asset.native(), amount: "1" });
    expect(tokenTransferCall(roundTrip(payment))).toBeNull();
    const mint = Operation.invokeContractFunction({
      contract: token,
      function: "mint",
      args: [xdr.ScVal.scvVoid()],
    });
    expect(tokenTransferCall(roundTrip(mint))).toBeNull();
  });
});

/** A stand-in for rpc.Server's simulateTransaction, which answers `retval` or `error`. */
function simulator(answer: { retval?: xdr.ScVal; error?: string }) {
  const seen: Transaction[] = [];
  const server = {
    simulateTransaction: async (tx: Transaction) => {
      seen.push(tx);
      if (answer.error) return { error: answer.error, latestLedger: 1 };
      return { transactionData: {}, latestLedger: 1, result: { auth: [], retval: answer.retval } };
    },
  } as unknown as rpc.Server;
  return { server, seen };
}

/** The contract call a simulated transaction made: its contract, function and arguments. */
function calledIn(tx: Transaction) {
  const call = tx.operations[0] as Operation.InvokeHostFunction;
  const invoke = invokeContractOf(call.func);
  return {
    contract: Address.fromScAddress(invoke.contractAddress).toString(),
    fn: invoke.functionName.toString(),
    args: invoke.args.map((arg) => scValToNative(arg) as unknown),
  };
}

describe("reads", () => {
  it("ask whether the token paid a transfer", async () => {
    const { server, seen } = simulator({ retval: xdr.ScVal.scvBool(true) });
    await expect(demoTokenPaid(server, networkPassphrase, token, U64_MAX)).resolves.toBe(true);
    expect(calledIn(seen[0]!)).toEqual({ contract: token, fn: "paid", args: [BigInt(U64_MAX)] });
  });

  it("read a balance in stroops", async () => {
    const holder = Keypair.random().publicKey();
    const { server, seen } = simulator({ retval: xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: 25n })) });
    await expect(tokenBalance(server, networkPassphrase, token, holder)).resolves.toBe(25n);
    expect(calledIn(seen[0]!)).toEqual({ contract: token, fn: "balance", args: [holder] });
  });

  it("report a failed simulation", async () => {
    const { server } = simulator({ error: "HostError: Error(Contract, #6)" });
    await expect(readContract(server, networkPassphrase, token, "paid")).rejects.toThrow("Error(Contract, #6)");
  });
});

describe("deployDemoToken", () => {
  it("deploys from the admin with the registry's salt, and names the token for the constructor", async () => {
    const admin = Keypair.random();
    let sent: Transaction | undefined;
    const server = {
      getAccount: async (address: string) => new Account(address, "100"),
      prepareTransaction: async (tx: Transaction) => tx,
      sendTransaction: async (tx: Transaction) => {
        sent = tx;
        return { status: "PENDING", hash: "cd".repeat(32) };
      },
      pollTransaction: async () => ({ status: rpc.Api.GetTransactionStatus.SUCCESS, ledger: 77 }),
    } as unknown as rpc.Server;
    const wasmHash = "ab".repeat(32);

    const result = await deployDemoToken({ server, admin, registryId, networkPassphrase, wasmHash });
    expect(result).toEqual({
      hash: "cd".repeat(32),
      ledger: 77,
      address: demoTokenAddress({ admin: admin.publicKey(), registryId, networkPassphrase }),
    });

    const operation = sent!.operations[0] as Operation.InvokeHostFunction;
    expect(sent!.source).toBe(admin.publicKey());
    if (operation.func.type !== "hostFunctionTypeCreateContractV2") throw new Error(`not a deploy: ${operation.func.type}`);
    const create = operation.func.createContractV2;
    if (create.executable.type !== "contractExecutableWasm") throw new Error("not wasm");
    if (create.contractIdPreimage.type !== "contractIdPreimageFromAddress") throw new Error("not deployed from an address");
    expect(bytesToHex(create.executable.wasmHash.toBytes())).toBe(wasmHash);
    expect(bytesToHex(create.contractIdPreimage.fromAddress.salt.toBytes())).toBe(bytesToHex(demoTokenSalt(registryId)));
    expect(create.constructorArgs.map((arg) => scValToNative(arg) as unknown)).toEqual([
      admin.publicKey(),
      registryId,
      DEMO_TOKEN.decimals,
      DEMO_TOKEN.name,
      DEMO_TOKEN.symbol,
    ]);
  });

  it("refuses a wasm hash that isn't 32 bytes", async () => {
    await expect(
      deployDemoToken({ server: {} as rpc.Server, admin: Keypair.random(), registryId, networkPassphrase, wasmHash: "abcd" }),
    ).rejects.toThrow("32 bytes");
  });
});
