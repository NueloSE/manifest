import { describe, expect, it } from "vitest";
import {
  Account,
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  type Transaction,
} from "@stellar/stellar-sdk";
import {
  AccountMissingError,
  PAYOUT_ASSET,
  bytesToHex,
  challengeMessage,
  challengeNonce,
  checkPayoutProof,
  createPayoutRequest,
  decodePayoutRequest,
  encodePayoutRequest,
  newPayoutId,
  parsePayoutRequest,
  payoutMemo,
  payoutOperation,
  proofLedgerKey,
  proveControlOperation,
  sendSigned,
  signSep53Message,
  type OwnershipChallenge,
} from "../src/index.ts";

const REGISTRY = StrKey.encodeContract(new Uint8Array(32).fill(1));
const payee = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(7));
const EXPIRES = 1_798_761_600; // 2027-01-01T00:00:00Z

const request: OwnershipChallenge = createPayoutRequest({
  payer: "prize_fund",
  owner: payee.publicKey(),
  amount: "100",
  expiresAt: EXPIRES,
  payoutId: "9007199254740993",
});

/** An RPC server that answers only what a test gives it. */
function stubServer(answers: Partial<Record<keyof rpc.Server, unknown>>): rpc.Server {
  return answers as unknown as rpc.Server;
}

/** getLedgerEntries' answer for a stored proof made at `time`, or for none. */
function proofEntries(time: number | null) {
  return async () => ({
    entries:
      time === null ? [] : [{ val: { type: "contractData", contractData: { val: nativeToScVal(BigInt(time), { type: "u64" }) } } }],
  });
}

describe("payout requests", () => {
  it("are ownership challenges in XLM, with the payer in the exchange field", () => {
    expect(request).toEqual({
      exchange: "prize_fund",
      transfer_id: "9007199254740993",
      owner: payee.publicKey(),
      amount: "100",
      asset: PAYOUT_ASSET,
      expires_at: EXPIRES,
    });
  });

  it("get a new random payout ID when none is given", () => {
    const ids = new Set(Array.from({ length: 20 }, () => newPayoutId()));
    expect(ids.size).toBe(20);
    for (const id of ids) {
      expect(id).toMatch(/^[1-9]\d{0,19}$/);
      expect(BigInt(id) < 2n ** 64n).toBe(true);
    }
    const made = createPayoutRequest({ payer: "prize_fund", owner: payee.publicKey(), amount: "5", expiresAt: EXPIRES });
    expect(made.transfer_id).toMatch(/^[1-9]\d*$/);
  });

  it("refuse a contract wallet, another asset and malformed fields", () => {
    expect(() => createPayoutRequest({ payer: "prize_fund", owner: REGISTRY, amount: "1", expiresAt: EXPIRES })).toThrow(
      /normal Stellar account/,
    );
    expect(() => parsePayoutRequest({ ...request, asset: "EUR" })).toThrow(/XLM/);
    expect(() => createPayoutRequest({ payer: "prize fund!", owner: payee.publicKey(), amount: "1", expiresAt: EXPIRES })).toThrow(
      /registry ID/,
    );
    expect(() => createPayoutRequest({ payer: "prize_fund", owner: payee.publicKey(), amount: "0", expiresAt: EXPIRES })).toThrow(
      /positive decimal/,
    );
  });

  it("travel as URL-safe text and come back the same, with the same nonce", () => {
    const text = encodePayoutRequest(request);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    const back = decodePayoutRequest(text);
    expect(back).toEqual(request);
    expect(bytesToHex(challengeNonce(back))).toBe(bytesToHex(challengeNonce(request)));
  });

  it("can't be read from text that isn't a request", () => {
    const text = encodePayoutRequest(request);
    expect(() => decodePayoutRequest("")).toThrow(TypeError);
    expect(() => decodePayoutRequest("not a request!")).toThrow(TypeError);
    expect(() => decodePayoutRequest(text.slice(0, -6))).toThrow(TypeError);
    expect(() => decodePayoutRequest("A".repeat(3000))).toThrow(TypeError);
    // A well-formed challenge that isn't a payout: in EUR.
    const eur = btoa(JSON.stringify({ ...request, asset: "EUR" }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(() => decodePayoutRequest(eur)).toThrow(/XLM/);
  });
});

describe("the proof's ledger key", () => {
  it("is the registry's persistent Proof(owner, nonce) entry", () => {
    const nonce = challengeNonce(request);
    const key = proofLedgerKey(REGISTRY, payee.publicKey(), nonce);
    expect(key.type).toBe("contractData");
    if (key.type !== "contractData") return;
    const { contract, key: storageKey, durability } = key.contractData;
    expect(Address.fromScAddress(contract).toString()).toBe(REGISTRY);
    expect(durability.name).toBe("persistent");
    const [tag, owner, keyNonce] = scValToNative(storageKey) as [string, string, Uint8Array];
    expect(tag).toBe("Proof");
    expect(owner).toBe(payee.publicKey());
    expect(bytesToHex(keyNonce)).toBe(bytesToHex(nonce));
  });

  it("needs a 32-byte nonce", () => {
    expect(() => proofLedgerKey(REGISTRY, payee.publicKey(), new Uint8Array(31))).toThrow(/32 bytes/);
  });
});

describe("checking a payout proof", () => {
  const before = EXPIRES - 3600;

  it("accepts a proof on Stellar made before the request expired", async () => {
    const server = stubServer({ getLedgerEntries: proofEntries(before) });
    await expect(checkPayoutProof({ server, registryId: REGISTRY, challenge: request })).resolves.toEqual({
      ok: true,
      method: "onchain",
      provedAt: before,
    });
  });

  it("refuses a request with no proof, or a proof made after it expired", async () => {
    const none = stubServer({ getLedgerEntries: proofEntries(null) });
    await expect(checkPayoutProof({ server: none, registryId: REGISTRY, challenge: request })).resolves.toEqual({
      ok: false,
      reason: "no_proof",
    });
    const late = stubServer({ getLedgerEntries: proofEntries(EXPIRES) });
    await expect(checkPayoutProof({ server: late, registryId: REGISTRY, challenge: request })).resolves.toEqual({
      ok: false,
      reason: "too_late",
    });
  });

  it("checks a signed message without asking Stellar", async () => {
    const server = stubServer({});
    const signature = signSep53Message(payee, challengeMessage(request));
    await expect(
      checkPayoutProof({ server, registryId: REGISTRY, challenge: request, signature, now: before }),
    ).resolves.toEqual({ ok: true, method: "message" });

    const stranger = signSep53Message(Keypair.random(), challengeMessage(request));
    await expect(
      checkPayoutProof({ server, registryId: REGISTRY, challenge: request, signature: stranger, now: before }),
    ).resolves.toEqual({ ok: false, reason: "bad_signature" });

    await expect(
      checkPayoutProof({ server, registryId: REGISTRY, challenge: request, signature, now: EXPIRES }),
    ).resolves.toEqual({ ok: false, reason: "expired" });
  });
});

describe("paying out", () => {
  const exists = (yes: boolean) => async () => ({ entries: yes ? [{ val: { type: "account" } }] : [] });

  it("pays an existing wallet in XLM", async () => {
    const { operation, opensAccount } = await payoutOperation(stubServer({ getLedgerEntries: exists(true) }), request);
    expect(opensAccount).toBe(false);
    expect(operation.body.type).toBe("payment");
  });

  it("opens a wallet that isn't on the network yet, with at least 1 XLM", async () => {
    const server = stubServer({ getLedgerEntries: exists(false) });
    const { operation, opensAccount } = await payoutOperation(server, request);
    expect(opensAccount).toBe(true);
    expect(operation.body.type).toBe("createAccount");
    const small = { ...request, amount: "0.5" };
    await expect(payoutOperation(server, small)).rejects.toThrow(/at least 1 XLM/);
  });

  it("carries the payout ID as its memo ID", () => {
    const memo = payoutMemo(request);
    expect(memo.type).toBe("id");
    expect(memo.value).toBe(request.transfer_id);
  });
});

describe("sending with a wallet's signature", () => {
  const payer = Keypair.random();

  function sendingServer(accountOnNetwork = true) {
    const sent: Transaction[] = [];
    const server = stubServer({
      getLedgerEntries: async () => ({ entries: accountOnNetwork ? [{ val: { type: "account" } }] : [] }),
      getAccount: async (id: string) => new Account(id, "41"),
      prepareTransaction: async (tx: Transaction) => tx,
      sendTransaction: async (tx: Transaction) => {
        sent.push(tx);
        return { status: "PENDING", hash: bytesToHex(tx.hash()) };
      },
      pollTransaction: async () => ({ status: rpc.Api.GetTransactionStatus.SUCCESS, ledger: 1234 }),
    });
    return { server, sent };
  }

  const signWith = (keypair: Keypair) => async (xdr: string) => {
    const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as Transaction;
    tx.sign(keypair);
    return tx.toXDR();
  };

  it("sends what the wallet signed and waits for it to land", async () => {
    const { server, sent } = sendingServer();
    const result = await sendSigned({
      server,
      source: payer.publicKey(),
      networkPassphrase: Networks.TESTNET,
      operations: [proveControlOperation(REGISTRY, payer.publicKey(), challengeNonce(request))],
      sign: signWith(payer),
    });
    expect(result.ledger).toBe(1234);
    const [tx] = sent;
    expect(sent).toHaveLength(1);
    expect(result.hash).toBe(bytesToHex(tx!.hash()));
    expect(tx!.signatures).toHaveLength(1);
    expect(tx!.operations[0]?.type).toBe("invokeHostFunction");
  });

  it("sends a payout with its memo ID", async () => {
    const { server, sent } = sendingServer();
    const { operation } = await payoutOperation(server, request);
    await sendSigned({
      server,
      source: payer.publicKey(),
      networkPassphrase: Networks.TESTNET,
      operations: [operation],
      memo: payoutMemo(request),
      sign: signWith(payer),
    });
    const [tx] = sent;
    expect(tx!.memo.type).toBe("id");
    expect(tx!.memo.value).toBe(request.transfer_id);
    expect(tx!.operations[0]).toMatchObject({ type: "payment", destination: payee.publicKey(), amount: "100.0000000" });
  });

  it("refuses a transaction the wallet changed before signing", async () => {
    const { server, sent } = sendingServer();
    const swap = async (xdr: string) => {
      const original = TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as Transaction;
      // Same source and fee, but the payment goes back to the payer.
      const other = new TransactionBuilder(new Account(payer.publicKey(), "41"), {
        fee: original.fee,
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(Operation.payment({ destination: payer.publicKey(), asset: Asset.native(), amount: "100" }))
        .setTimeout(300)
        .build();
      other.sign(payer);
      return other.toXDR();
    };
    await expect(
      sendSigned({
        server,
        source: payer.publicKey(),
        networkPassphrase: Networks.TESTNET,
        operations: [(await payoutOperation(stubServer({ getLedgerEntries: async () => ({ entries: [{}] }) }), request)).operation],
        sign: swap,
      }),
    ).rejects.toThrow(/different transaction/);
    expect(sent).toHaveLength(0);
  });

  it("says so when the sending account isn't on the network", async () => {
    const { server } = sendingServer(false);
    await expect(
      sendSigned({
        server,
        source: payer.publicKey(),
        networkPassphrase: Networks.TESTNET,
        operations: [proveControlOperation(REGISTRY, payer.publicKey(), challengeNonce(request))],
        sign: signWith(payer),
      }),
    ).rejects.toBeInstanceOf(AccountMissingError);
  });
});
