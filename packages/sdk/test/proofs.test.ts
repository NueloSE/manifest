import { describe, expect, it } from "vitest";
import { Account, Asset, Keypair, Networks, Operation, Transaction, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  attachProveControlSignature,
  buildProveControlEntry,
  isBusyRpc,
  proveControlArgs,
  proveControlInvocation,
  RpcBusyError,
  sha256,
  signAuthEntryPreimage,
  SEND_ATTEMPTS,
  submitProveControl,
  submitTransaction,
  verifyAuthEntrySignature,
  whileBusy,
  type AuthEntryKind,
} from "../src/index.ts";

const contractId = Asset.native().contractId(Networks.TESTNET);
const networkPassphrase = Networks.TESTNET;
const nonce = sha256("a challenge's canonical JSON");
const validUntilLedgerSeq = 1_000_000;

describe.each<AuthEntryKind>(["v2", "legacy"])("%s prove_control entry", (kind) => {
  const owner = Keypair.random();
  const unsigned = buildProveControlEntry({
    contractId,
    owner: owner.publicKey(),
    nonce,
    validUntilLedgerSeq,
    networkPassphrase,
    kind,
  });
  const signature = signAuthEntryPreimage(owner, unsigned.preimageXdr);

  it("asks the owner to authorize exactly prove_control(owner, nonce)", () => {
    const entry = xdr.SorobanAuthorizationEntry.fromXdr(unsigned.entryXdr, "base64");
    const expected = proveControlInvocation({ contractId, owner: owner.publicKey(), nonce });
    expect(entry.rootInvocation.toXdr("base64")).toBe(expected.toXdr("base64"));
    expect(entry.credentials.type).toBe(kind === "v2" ? "sorobanCredentialsAddressV2" : "sorobanCredentialsAddress");
  });

  it("gives the wallet a preimage that the owner's signature verifies against", () => {
    expect(unsigned.kind).toBe(kind);
    expect(verifyAuthEntrySignature({ address: owner.publicKey(), preimageXdr: unsigned.preimageXdr, signature })).toBe(
      kind,
    );
  });

  it("puts the owner's signature and expiry into the entry", async () => {
    const signed = await attachProveControlSignature({
      entryXdr: unsigned.entryXdr,
      signature,
      validUntilLedgerSeq,
      networkPassphrase,
    });
    const credentials = signed.credentials;
    if (credentials.type !== "sorobanCredentialsAddress" && credentials.type !== "sorobanCredentialsAddressV2") {
      throw new Error(`expected address credentials, got ${credentials.type}`);
    }
    expect(credentials.value.signatureExpirationLedger).toBe(validUntilLedgerSeq);
    expect(credentials.value.signature.type).toBe("scvVec");
    expect(signed.rootInvocation.toXdr("base64")).toBe(
      xdr.SorobanAuthorizationEntry.fromXdr(unsigned.entryXdr, "base64").rootInvocation.toXdr("base64"),
    );
  });

  it("refuses another account's signature", async () => {
    const forged = signAuthEntryPreimage(Keypair.random(), unsigned.preimageXdr);
    await expect(
      attachProveControlSignature({ entryXdr: unsigned.entryXdr, signature: forged, validUntilLedgerSeq, networkPassphrase }),
    ).rejects.toThrow(/doesn't match/);
  });

  it("refuses the signature for a different expiry or network", async () => {
    await expect(
      attachProveControlSignature({
        entryXdr: unsigned.entryXdr,
        signature,
        validUntilLedgerSeq: validUntilLedgerSeq + 1,
        networkPassphrase,
      }),
    ).rejects.toThrow(/doesn't match/);
    await expect(
      attachProveControlSignature({
        entryXdr: unsigned.entryXdr,
        signature,
        validUntilLedgerSeq,
        networkPassphrase: Networks.PUBLIC,
      }),
    ).rejects.toThrow(/doesn't match/);
  });
});

describe("prove_control arguments", () => {
  it("are the owner's address and the 32-byte nonce", () => {
    const owner = Keypair.random().publicKey();
    const [address, bytes] = proveControlArgs({ owner, nonce });
    expect(address?.type).toBe("scvAddress");
    expect(bytes?.type).toBe("scvBytes");
    expect(scValToNative(address!)).toBe(owner);
    expect(scValToNative(bytes!)).toEqual(nonce);
  });

  it("refuse a nonce that isn't 32 bytes", () => {
    expect(() => proveControlArgs({ owner: Keypair.random().publicKey(), nonce: new Uint8Array(31) })).toThrow(/32 bytes/);
  });

  it("default to a fresh replay nonce for each entry", () => {
    const owner = Keypair.random().publicKey();
    const params = { contractId, owner, nonce, validUntilLedgerSeq, networkPassphrase };
    expect(buildProveControlEntry(params).entryXdr).not.toBe(buildProveControlEntry(params).entryXdr);
  });
});

/** A stand-in for rpc.Server that records what it was sent. */
type SendOutcome = "PENDING" | "DUPLICATE" | "ERROR" | "TRY_AGAIN_LATER" | "txBadSeq" | "txInsufficientFee";

/** A refusal as RPC reports it; a result code stands for an ERROR with that code. */
function sendResponse(outcome: SendOutcome) {
  if (outcome !== "txBadSeq" && outcome !== "txInsufficientFee") return { status: outcome, hash: "ab".repeat(32) };
  const errorResult = new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString("100"),
    result: outcome === "txBadSeq" ? xdr.TransactionResultResult.txBadSeq() : xdr.TransactionResultResult.txInsufficientFee(),
    ext: xdr.TransactionResultExt.v0(),
  });
  return { status: "ERROR", hash: "ab".repeat(32), errorResult };
}

/** What testnet's RPC answered on 29 Dec 2026 while overloaded: a JSON-RPC error object, not an Error. */
const queueFull = { code: -32004, message: "preflight queue full; retry later" };

/** How many times each read-only call answers "busy" before it answers. */
type BusyAnswers = { account?: number; prepare?: number; poll?: number };

/**
 * An RPC server that answers each send with the next of `sends` (the last
 * one repeats), and counts the sequence number up as transactions land.
 */
function fakeServer(outcome: { send?: SendOutcome; sends?: SendOutcome[]; poll?: string; busy?: BusyAnswers } = {}) {
  const sends = outcome.sends ?? [outcome.send ?? "PENDING"];
  const busy = { account: 0, prepare: 0, poll: 0, ...outcome.busy };
  const seen = {
    prepared: undefined as Transaction | undefined,
    sent: undefined as Transaction | undefined,
    sentAll: [] as Transaction[],
    accountReads: 0,
    prepares: 0,
    polls: 0,
  };
  let sequence = 100n;
  const server = {
    getAccount: async (address: string) => {
      seen.accountReads++;
      if (seen.accountReads <= busy.account) throw queueFull;
      return new Account(address, String(sequence));
    },
    prepareTransaction: async (tx: Transaction) => {
      seen.prepares++;
      if (seen.prepares <= busy.prepare) throw queueFull;
      seen.prepared = tx;
      return tx;
    },
    sendTransaction: async (tx: Transaction) => {
      seen.sent = tx;
      seen.sentAll.push(tx);
      // Another sender's transaction lands in between, using up a sequence number.
      sequence++;
      return sendResponse(sends[Math.min(seen.sentAll.length - 1, sends.length - 1)]!);
    },
    pollTransaction: async () => {
      seen.polls++;
      if (seen.polls <= busy.poll) throw queueFull;
      return { status: outcome.poll ?? rpc.Api.GetTransactionStatus.SUCCESS, ledger: 4242 };
    },
  } as unknown as rpc.Server;
  return { server, seen };
}

describe("submitProveControl", () => {
  const owner = Keypair.random();
  const exchange = Keypair.random();
  const unsigned = buildProveControlEntry({ contractId, owner: owner.publicKey(), nonce, validUntilLedgerSeq, networkPassphrase });

  it("sends the owner's signed entry from the exchange's account, signed by the exchange", async () => {
    const signedEntry = await attachProveControlSignature({
      entryXdr: unsigned.entryXdr,
      signature: signAuthEntryPreimage(owner, unsigned.preimageXdr),
      validUntilLedgerSeq,
      networkPassphrase,
    });
    const { server, seen } = fakeServer();
    const result = await submitProveControl({
      server,
      source: exchange,
      contractId,
      owner: owner.publicKey(),
      nonce,
      signedEntry,
      networkPassphrase,
    });

    expect(result).toEqual({ hash: "ab".repeat(32), ledger: 4242 });
    const tx = seen.sent!;
    expect(seen.prepared).toBe(tx);
    expect(tx.source).toBe(exchange.publicKey());
    expect(tx.operations).toHaveLength(1);
    const op = tx.operations[0] as { type: string; auth?: xdr.SorobanAuthorizationEntry[] };
    expect(op.type).toBe("invokeHostFunction");
    expect(op.auth?.map((entry) => entry.toXdr("base64"))).toEqual([signedEntry.toXdr("base64")]);
    expect(tx.signatures).toHaveLength(1);
    expect(exchange.verify(tx.hash(), tx.signatures[0]!.signature)).toBe(true);
  });
});

describe("submitTransaction", () => {
  const source = Keypair.random();
  const send = (server: rpc.Server) =>
    submitTransaction({ server, source, networkPassphrase, operations: [], retryDelayMs: 0 });

  it("throws when the network refuses the transaction", async () => {
    const { server, seen } = fakeServer({ send: "ERROR" });
    await expect(send(server)).rejects.toThrow(/refused/);
    expect(seen.sentAll).toHaveLength(1);
  });

  it("throws when the transaction fails on-chain", async () => {
    const { server } = fakeServer({ poll: rpc.Api.GetTransactionStatus.FAILED });
    await expect(send(server)).rejects.toThrow(/did not succeed: FAILED/);
  });

  it("skips simulation for classic operations", async () => {
    const { server, seen } = fakeServer();
    await send(server);
    expect(seen.prepared).toBeUndefined();
    expect(seen.sent?.source).toBe(source.publicKey());
  });

  it.each<SendOutcome>(["TRY_AGAIN_LATER", "txBadSeq", "txInsufficientFee"])(
    "sends again with a fresh sequence number after %s, when another transaction from the account got in first",
    async (clash) => {
      const { server, seen } = fakeServer({ sends: [clash, "PENDING"] });
      await expect(send(server)).resolves.toEqual({ hash: "ab".repeat(32), ledger: 4242 });
      expect(seen.sentAll).toHaveLength(2);
      expect(seen.accountReads).toBe(2);
      const [first, second] = seen.sentAll.map((tx) => BigInt(tx.sequence));
      expect(second).toBeGreaterThan(first!);
      expect(seen.sentAll[1]!.signatures).toHaveLength(1);
    },
  );

  it(`gives up after ${SEND_ATTEMPTS} clashes in a row`, async () => {
    const { server, seen } = fakeServer({ send: "TRY_AGAIN_LATER" });
    await expect(send(server)).rejects.toThrow(/refused the transaction: TRY_AGAIN_LATER/);
    expect(seen.sentAll).toHaveLength(SEND_ATTEMPTS);
  });

  it("doesn't resend after other refusals", async () => {
    const { server, seen } = fakeServer({ sends: ["ERROR", "PENDING"] });
    await expect(send(server)).rejects.toThrow(/refused the transaction: ERROR/);
    expect(seen.sentAll).toHaveLength(1);
  });
});

describe("a busy RPC", () => {
  it("is recognized from testnet's answer and from a gateway's 429 or 503", () => {
    expect(isBusyRpc(queueFull)).toBe(true);
    expect(isBusyRpc({ response: { status: 429 } })).toBe(true);
    expect(isBusyRpc({ response: { status: 503 } })).toBe(true);
    expect(isBusyRpc(new Error("Too Many Requests"))).toBe(true);
    expect(isBusyRpc(new RpcBusyError())).toBe(true);
  });

  it("isn't confused with a failure that asking again won't fix", () => {
    expect(isBusyRpc(new Error("simulation failed: HostError: Error(Contract, #3)"))).toBe(false);
    expect(isBusyRpc({ code: -32602, message: "invalid params" })).toBe(false);
    expect(isBusyRpc({ response: { status: 500 } })).toBe(false);
    expect(isBusyRpc("retry later")).toBe(false);
    expect(isBusyRpc(null)).toBe(false);
  });
});

describe("whileBusy", () => {
  /** A call that answers busy `times` times, then "done". */
  function busyFor(times: number, failure: unknown = queueFull) {
    let calls = 0;
    const call = async () => {
      calls++;
      if (calls <= times) throw failure;
      return "done";
    };
    return { call, calls: () => calls };
  }

  it("asks again while the RPC is busy, then returns the answer", async () => {
    const answer = busyFor(2);
    await expect(whileBusy(answer.call, 0)).resolves.toBe("done");
    expect(answer.calls()).toBe(3);
  });

  it(`gives up with RpcBusyError after ${SEND_ATTEMPTS} busy answers`, async () => {
    const answer = busyFor(Infinity);
    await expect(whileBusy(answer.call, 0)).rejects.toBeInstanceOf(RpcBusyError);
    expect(answer.calls()).toBe(SEND_ATTEMPTS);
  });

  it("passes any other failure on at once", async () => {
    const failure = new Error("simulation failed: HostError: Error(Contract, #1)");
    const answer = busyFor(1, failure);
    await expect(whileBusy(answer.call, 0)).rejects.toBe(failure);
    expect(answer.calls()).toBe(1);
  });

  it("doesn't ask again when an inner call already gave up", async () => {
    const inner = busyFor(Infinity);
    await expect(whileBusy(() => whileBusy(inner.call, 0), 0)).rejects.toBeInstanceOf(RpcBusyError);
    expect(inner.calls()).toBe(SEND_ATTEMPTS);
  });
});

describe("submitTransaction on a busy RPC", () => {
  const source = Keypair.random();
  const contractCall = Operation.invokeContractFunction({ contract: contractId, function: "has_proof", args: [] });
  const send = (server: rpc.Server) =>
    submitTransaction({ server, source, networkPassphrase, operations: [contractCall], retryDelayMs: 0 });

  it("asks again before the send, and sends once", async () => {
    const { server, seen } = fakeServer({ busy: { account: 2, prepare: 2, poll: 2 } });
    await expect(send(server)).resolves.toEqual({ hash: "ab".repeat(32), ledger: 4242 });
    expect(seen.accountReads).toBe(3);
    expect(seen.prepares).toBe(3);
    expect(seen.polls).toBe(3);
    expect(seen.sentAll).toHaveLength(1);
  });

  it("never sends again while waiting for the result", async () => {
    const { server, seen } = fakeServer({ busy: { poll: Infinity } });
    await expect(send(server)).rejects.toBeInstanceOf(RpcBusyError);
    expect(seen.sentAll).toHaveLength(1);
  });

  it("sends nothing when the simulation stays busy", async () => {
    const { server, seen } = fakeServer({ busy: { prepare: Infinity } });
    await expect(send(server)).rejects.toBeInstanceOf(RpcBusyError);
    expect(seen.sentAll).toHaveLength(0);
  });
});
