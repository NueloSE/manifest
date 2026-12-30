// Story 2 through the real route handlers: Exchange A sends Ana's record to
// Exchange B, B checks it and decides, A pays. Stellar is an in-memory
// registry (lib/server/chain), and A's posts to B go straight to B's inbox
// route (lib/server/peers), so these tests need no network.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Asset, Keypair, Networks } from "@stellar/stellar-sdk";
import {
  DiscoveryError,
  boxKeyPair,
  bytesToHex,
  demoTokenAddress,
  fakeTransferRecord,
  newBoxSecretKey,
  readTravelRuleToml,
  sealRecord,
  type DiscoveredVasp,
} from "@manifest/sdk";
import type { Chain, PaymentFacts } from "@/lib/server/chain";
import type { Peers } from "@/lib/server/peers";
import type { InboxView, VaspTransfer } from "@/lib/transfer";

const registryId = Asset.native().contractId(Networks.TESTNET);
const exchangeA = Keypair.random();
const exchangeB = Keypair.random();
const issuer = Keypair.random();
const boxA = newBoxSecretKey();
const boxB = newBoxSecretKey();
const DEMOEUR = `DEMOEUR:${issuer.publicKey()}`;
const TOKEN = demoTokenAddress({ admin: issuer.publicKey(), registryId, networkPassphrase: Networks.TESTNET });
const TREUR = `TREUR:${TOKEN}`;
const COMMIT_TX = "c1".repeat(32);
const DECIDE_TX = "d1".repeat(32);
const PAY_TX = "e1".repeat(32);

// --- Stellar, in memory -------------------------------------------------------

type OnchainTransfer = NonNullable<Awaited<ReturnType<Chain["getTransfer"]>>>;
let registry: Map<string, OnchainTransfer>;
let payments: Map<string, PaymentFacts>;
/** The transfers the demo token has paid: its paid(id). */
let tokenPaid: Set<string>;

const chain = {
  vaspOf: vi.fn<Chain["vaspOf"]>(),
  latestLedger: vi.fn<Chain["latestLedger"]>(),
  accountState: vi.fn<Chain["accountState"]>(),
  submitProveControl: vi.fn<Chain["submitProveControl"]>(),
  pay: vi.fn<Chain["pay"]>(),
  payToken: vi.fn<Chain["payToken"]>(),
  findTokenPayment: vi.fn<Chain["findTokenPayment"]>(),
  getVasp: vi.fn<Chain["getVasp"]>(),
  getTransfer: vi.fn<Chain["getTransfer"]>(),
  isCleared: vi.fn<Chain["isCleared"]>(),
  commit: vi.fn<Chain["commit"]>(),
  decide: vi.fn<Chain["decide"]>(),
  findEvent: vi.fn<Chain["findEvent"]>(),
  getPayment: vi.fn<Chain["getPayment"]>(),
};
vi.mock("@/lib/server/chain", () => ({ getChain: () => chain }));

// --- The other exchange, in process -------------------------------------------

const peers = { discover: vi.fn<Peers["discover"]>(), post: vi.fn<Peers["post"]>() };
vi.mock("@/lib/server/peers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/peers")>()),
  getPeers: () => peers,
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));

const { PeerError } = await import("@/lib/server/peers");
const transfersRoute = await import("@/app/api/transfers/route");
const { POST: sendRoute } = await import("@/app/api/transfers/[id]/send/route");
const { GET: transferRoute } = await import("@/app/api/transfers/[id]/route");
const { POST: payRoute } = await import("@/app/api/transfers/[id]/pay/route");
const inboxRoute = await import("@/app/api/vasps/[id]/inbox/route");
const { POST: decideRoute } = await import("@/app/api/vasps/[id]/decide/route");
const { GET: tomlRoute } = await import("@/app/exchange-b/.well-known/stellar.toml/route");

function discovered(id: string): DiscoveredVasp {
  const slug = id.replace("_", "-");
  return {
    id,
    admin: id === "exchange_a" ? exchangeA.publicKey() : exchangeB.publicKey(),
    homeDomain: `localhost:3000/${slug}`,
    tomlUrl: `http://localhost:3000/${slug}/.well-known/stellar.toml`,
    endpoint: `http://localhost:3000/api/vasps/${id}/inbox`,
    encryptionKey: boxKeyPair(id === "exchange_a" ? boxA : boxB).publicKey,
    orgName: id === "exchange_a" ? "Exchange A Demo, S.L." : "Exchange B Demo Ltda.",
    networkPassphrase: Networks.TESTNET,
    accounts: [],
  };
}

/** Posts to B's inbox route as the network would, turning its errors into PeerErrors. */
async function postToInbox(endpoint: string, body: unknown): Promise<unknown> {
  const id = /\/api\/vasps\/([a-z_]+)\/inbox$/.exec(endpoint)![1]!;
  const res = await inboxRoute.POST(post(body), params(id) as never);
  const answer = (await res.json()) as { error?: string };
  if (!res.ok) throw new PeerError("refused", answer.error ?? `it answered ${res.status}`);
  return answer;
}

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), "manifest-transfers-"));
  vi.stubEnv("MANIFEST_DATA_DIR", dataDir);
  vi.stubEnv("MANIFEST_REGISTRY_CONTRACT_ID", registryId);
  vi.stubEnv("EXCHANGE_A_SECRET_KEY", exchangeA.secret());
  vi.stubEnv("EXCHANGE_B_SECRET_KEY", exchangeB.secret());
  vi.stubEnv("EXCHANGE_A_BOX_SECRET_KEY", boxA);
  vi.stubEnv("EXCHANGE_B_BOX_SECRET_KEY", boxB);
  vi.stubEnv("DEMOEUR_ISSUER", issuer.publicKey());
  vi.stubEnv("NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE", Networks.TESTNET);
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("KV_REST_API_URL", "");

  registry = new Map();
  payments = new Map();
  tokenPaid = new Set();
  chain.vaspOf.mockImplementation(async (account) =>
    account === exchangeA.publicKey() ? "exchange_a" : account === exchangeB.publicKey() ? "exchange_b" : null,
  );
  chain.latestLedger.mockResolvedValue(2_000);
  chain.getTransfer.mockImplementation(async (id) => registry.get(id) ?? null);
  chain.isCleared.mockImplementation(async (id) => registry.get(id)?.status.tag === "Accepted");
  chain.commit.mockImplementation(async ({ transferId, fromVasp, toVasp, payloadHash }) => {
    if (registry.has(transferId)) throw new Error("HostError: Error(Contract, #2)");
    registry.set(transferId, {
      from_vasp: fromVasp,
      to_vasp: toVasp,
      payload_hash: Buffer.from(payloadHash),
      status: { tag: "Committed", values: undefined },
      committed_at: 1_767_000_000n,
      decided_at: null,
    } as OnchainTransfer);
    return { hash: COMMIT_TX, ledger: 2_001 };
  });
  chain.decide.mockImplementation(async ({ transferId, accept }) => {
    const record = registry.get(transferId);
    if (!record) throw new Error("HostError: Error(Contract, #1)");
    if (record.status.tag !== "Committed") throw new Error("HostError: Error(Contract, #4)");
    record.status = { tag: accept ? "Accepted" : "Rejected", values: undefined } as OnchainTransfer["status"];
    record.decided_at = 1_767_000_010n;
    return { hash: DECIDE_TX, ledger: 2_002 };
  });
  chain.findEvent.mockImplementation(async (name, transferId) => {
    const record = registry.get(transferId);
    if (!record) return null;
    return name === "transfer_decided"
      ? { txHash: DECIDE_TX, ledger: 2_002, at: "2026-12-29T10:00:10Z", value: { accepted: record.status.tag === "Accepted" } }
      : { txHash: COMMIT_TX, ledger: 2_001, at: "2026-12-29T10:00:05Z", value: {} };
  });
  chain.pay.mockImplementation(async ({ destination, payout, memoId }) => {
    payments.set(PAY_TX, {
      hash: PAY_TX,
      ledger: 2_003,
      at: "2026-12-29T10:00:20.000Z",
      source: exchangeA.publicKey(),
      memoId,
      payments: [{ from: exchangeA.publicKey(), to: destination, asset: DEMOEUR, amount: payout.amount, muxedId: null }],
    });
    return { hash: PAY_TX, ledger: 2_003 };
  });
  // The demo token: it asks the registry, and pays each transfer once.
  chain.payToken.mockImplementation(async ({ destination, transferId, amount }) => {
    if (registry.get(transferId)?.status.tag !== "Accepted") throw new Error("HostError: Error(Contract, #6)");
    if (tokenPaid.has(transferId)) throw new Error("HostError: Error(Contract, #8)");
    tokenPaid.add(transferId);
    payments.set(PAY_TX, {
      hash: PAY_TX,
      ledger: 2_003,
      at: "2026-12-29T10:00:20.000Z",
      source: exchangeA.publicKey(),
      memoId: null,
      payments: [{ from: exchangeA.publicKey(), to: destination, asset: TREUR, amount, muxedId: transferId }],
    });
    return { hash: PAY_TX, ledger: 2_003 };
  });
  chain.findTokenPayment.mockImplementation(async ({ transferId }) =>
    tokenPaid.has(transferId) ? { txHash: PAY_TX, ledger: 2_003, at: "2026-12-29T10:00:20Z", value: {} } : null,
  );
  chain.getPayment.mockImplementation(async (hash) => payments.get(hash) ?? null);
  peers.discover.mockImplementation(async (id) => discovered(id));
  peers.post.mockImplementation(postToInbox);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

function post(body: unknown): Request {
  return new Request("http://localhost:3000/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function json<T>(res: Response | Promise<Response>): Promise<T> {
  return (await (await res).json()) as T;
}

async function create(body: Record<string, unknown> = {}): Promise<VaspTransfer> {
  const res = await transfersRoute.POST(post(body));
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
  return json<VaspTransfer>(res);
}

async function send(id: string): Promise<Response> {
  return sendRoute(new Request("http://localhost:3000/api", { method: "POST" }), params(id) as never);
}

async function inbox(): Promise<InboxView[]> {
  return json<InboxView[]>(inboxRoute.GET(new Request("http://localhost:3000/api"), params("exchange_b") as never));
}

async function decide(transferId: string, accept: boolean): Promise<Response> {
  return decideRoute(post({ transferId, accept }), params("exchange_b") as never);
}

async function pay(id: string): Promise<Response> {
  return payRoute(new Request("http://localhost:3000/api", { method: "POST" }), params(id) as never);
}

async function transfer(id: string): Promise<VaspTransfer> {
  return json<VaspTransfer>(transferRoute(new Request("http://localhost:3000/api"), params(id) as never));
}

describe("story 2: Exchange A to Exchange B", () => {
  it("runs from record to payment, with commit, decide and payment on Stellar", async () => {
    // A finds B through the registry and its stellar.toml, and builds the record.
    const created = await create();
    expect(created).toMatchObject({
      kind: "vasp",
      from: "exchange_a",
      to: "exchange_b",
      amount: "2000.00",
      destination: exchangeB.publicKey(),
      payout: { asset: "TREUR", amount: "2000.0000000" },
      originator: "ana",
      beneficiary: "lucas",
      status: "ready",
      counterparty: { id: "exchange_b", name: "Exchange B Demo Ltda.", endpoint: "http://localhost:3000/api/vasps/exchange_b/inbox" },
    });
    expect(created.record.transfer).toMatchObject({ transferId: created.id, asset: TREUR, network: Networks.TESTNET });
    expect(peers.discover).toHaveBeenCalledWith("exchange_b");

    // A seals it for B, B takes it, A commits the hash.
    const sent = await json<VaspTransfer>(send(created.id));
    expect(sent.status).toBe("committed");
    expect(sent.commit).toMatchObject({ txHash: COMMIT_TX, ledger: 2_001 });
    expect(bytesToHex(registry.get(created.id)!.payload_hash)).toBe(sent.sealed!.payloadHash);
    expect(peers.post).toHaveBeenCalledWith(created.counterparty.endpoint, sent.sealed!.envelope);
    // B looked A up to check the sender's key.
    expect(peers.discover).toHaveBeenCalledWith("exchange_a");

    // B sees the record, and every check passes.
    const [entry] = await inbox();
    expect(entry).toMatchObject({
      transferId: created.id,
      from: "exchange_a",
      status: "committed",
      payloadHash: sent.sealed!.payloadHash,
      salt: sent.sealed!.salt,
      checks: { hashMatches: true, customer: { known: true, name: "Lucas Ejemplo Costa" } },
    });
    expect(entry!.record).toEqual(created.record);
    expect(entry!.checks.requirements.every((r) => r.met)).toBe(true);

    // B accepts on Stellar; A reads the decision from Stellar, not from B.
    const decided = await json<InboxView>(decide(created.id, true));
    expect(decided).toMatchObject({ status: "accepted", decision: { accepted: true, txHash: DECIDE_TX } });
    const seen = await transfer(created.id);
    expect(seen).toMatchObject({ status: "accepted", decision: { accepted: true, txHash: DECIDE_TX, ledger: 2_002 } });

    // A pays through the demo token, which names the transfer in the
    // destination's muxed ID, and B checks the payment on Stellar.
    const paid = await json<VaspTransfer>(pay(created.id));
    expect(paid).toMatchObject({ status: "paid", payment: { txHash: PAY_TX, ledger: 2_003 }, paymentNotice: { delivered: true } });
    expect(chain.payToken).toHaveBeenCalledWith({ destination: exchangeB.publicKey(), transferId: created.id, amount: "2000.0000000" });
    expect(chain.pay).not.toHaveBeenCalled();
    const [after] = await inbox();
    expect(after).toMatchObject({ status: "paid", payment: { txHash: PAY_TX, amount: "2000.0000000", asset: TREUR } });

    // Lists show the newest first.
    const listed = await json<VaspTransfer[]>(transfersRoute.GET());
    expect(listed.map((t) => t.id)).toEqual([created.id]);
    expect(listed[0]!.status).toBe("paid");
  });

  it("recovers a token payment that landed without its answer", async () => {
    const created = await create();
    await send(created.id);
    await decide(created.id, true);
    const real = chain.payToken.getMockImplementation()!;
    chain.payToken.mockImplementationOnce(async (args) => {
      await real(args);
      throw new Error("lost connection");
    });
    expect((await pay(created.id)).status).toBe(502);
    expect((await transfer(created.id)).status).toBe("accepted");

    // The retry hits the token's AlreadyPaid, and finds the payment's event.
    const retried = await json<VaspTransfer>(pay(created.id));
    expect(retried).toMatchObject({ status: "paid", payment: { txHash: PAY_TX, ledger: 2_003 }, paymentNotice: { delivered: true } });
    expect(chain.findTokenPayment).toHaveBeenCalledWith({ destination: exchangeB.publicKey(), transferId: created.id, fromLedger: 2_001 });
  });

  it("says what the token's refusals mean, and lets a refused payment be tried again", async () => {
    const created = await create();
    await send(created.id);
    await decide(created.id, true);
    const refusals: [string, number, string][] = [
      ["#6", 409, "not_cleared"],
      ["#7", 409, "wrong_exchanges"],
      ["#2", 502, "float_empty"],
      ["#8", 409, "already_paid"], // paid, but its event isn't found yet
    ];
    for (const [code, status, name] of refusals) {
      chain.payToken.mockRejectedValueOnce(new Error(`HostError: Error(Contract, ${code})`));
      const res = await pay(created.id);
      expect([res.status, (await json<{ code: string }>(res)).code], code).toEqual([status, name]);
      expect((await transfer(created.id)).status).toBe("accepted");
    }
    expect((await json<VaspTransfer>(pay(created.id))).status).toBe("paid");
  });

  it("pays a transfer made before the demo token in DEMOEUR, with the transfer ID as memo ID", async () => {
    const created = await create();
    // As such a transfer was kept: a DEMOEUR record and payout.
    const { getStore } = await import("@/lib/server/store");
    await getStore(registryId).update("transfers", created.id, (current) => ({
      ...current,
      payout: { asset: "DEMOEUR", amount: current.payout.amount },
      record: { ...current.record, transfer: { ...current.record.transfer, asset: DEMOEUR } },
    }));
    await send(created.id);
    await decide(created.id, true);

    const paid = await json<VaspTransfer>(pay(created.id));
    expect(paid).toMatchObject({ status: "paid", payout: { asset: "DEMOEUR" }, paymentNotice: { delivered: true } });
    expect(chain.pay).toHaveBeenCalledWith({
      destination: exchangeB.publicKey(),
      payout: { asset: "DEMOEUR", amount: "2000.0000000", createsAccount: false },
      memoId: created.id,
    });
    expect(chain.payToken).not.toHaveBeenCalled();
    expect((await inbox())[0]).toMatchObject({ status: "paid", payment: { asset: DEMOEUR } });
  });

  it("sends once: a second send changes nothing", async () => {
    const created = await create();
    const first = await json<VaspTransfer>(send(created.id));
    const second = await json<VaspTransfer>(send(created.id));
    expect(second.sealed).toEqual(first.sealed);
    expect(second.commit).toEqual(first.commit);
    expect(chain.commit).toHaveBeenCalledTimes(1);
    expect(peers.post).toHaveBeenCalledTimes(1);
  });

  it("retries only the commit when the commit failed after delivery", async () => {
    const created = await create();
    chain.commit.mockRejectedValueOnce(new Error("timeout waiting for the network"));
    const failed = await send(created.id);
    expect(failed.status).toBe(502);
    expect((await json<{ error: string }>(failed)).error).toMatch(/didn't accept the commit/);
    expect((await transfer(created.id)).status).toBe("record_sent");

    const retried = await json<VaspTransfer>(send(created.id));
    expect(retried.status).toBe("committed");
    expect(peers.post).toHaveBeenCalledTimes(1);
    expect(chain.commit).toHaveBeenCalledTimes(2);
  });

  it("recovers a commit that landed without its answer", async () => {
    const created = await create();
    const real = chain.commit.getMockImplementation()!;
    chain.commit.mockImplementationOnce(async (args) => {
      await real(args);
      throw new Error("lost connection");
    });
    expect((await send(created.id)).status).toBe(502);
    // The retry hits AlreadyExists, finds its own hash on Stellar, and the commit's transaction.
    const retried = await json<VaspTransfer>(send(created.id));
    expect(retried).toMatchObject({ status: "committed", commit: { txHash: COMMIT_TX, ledger: 2_001 } });
  });

  it("says so when B refuses the record, and commits nothing", async () => {
    const created = await create();
    // B finds a different key for A than the one A sealed with.
    peers.discover.mockImplementation(async (id) =>
      id === "exchange_a" ? { ...discovered(id), encryptionKey: boxKeyPair(newBoxSecretKey()).publicKey } : discovered(id),
    );
    const res = await send(created.id);
    expect(res.status).toBe(502);
    expect((await json<{ error: string }>(res)).error).toMatch(
      /^Exchange B Demo Ltda\. refused the record: The envelope's sender key isn't the one exchange_a publishes/,
    );
    expect(chain.commit).not.toHaveBeenCalled();
    expect((await transfer(created.id)).status).toBe("ready");
  });

  it("lets B reject a record whose hash doesn't match Stellar, and A then won't pay", async () => {
    const created = await create();
    await send(created.id);
    registry.get(created.id)!.payload_hash = Buffer.alloc(32, 7);

    const [entry] = await inbox();
    expect(entry!.checks.hashMatches).toBe(false);
    const refused = await decide(created.id, true);
    expect(refused.status).toBe(422);
    expect((await json<{ code: string }>(refused)).code).toBe("hash_mismatch");
    expect(chain.decide).not.toHaveBeenCalled();

    const rejected = await json<InboxView>(decide(created.id, false));
    expect(rejected).toMatchObject({ status: "rejected", decision: { accepted: false } });
    expect((await transfer(created.id)).status).toBe("rejected");
    const res = await pay(created.id);
    expect(res.status).toBe(409);
    expect((await json<{ error: string }>(res)).error).toMatch(/rejected this transfer on Stellar/);
    expect(chain.pay).not.toHaveBeenCalled();
    expect(chain.payToken).not.toHaveBeenCalled();
  });

  it("keeps a decision once made", async () => {
    const created = await create();
    await send(created.id);
    await decide(created.id, true);
    expect((await json<InboxView>(decide(created.id, true))).status).toBe("accepted");
    const changed = await decide(created.id, false);
    expect(changed.status).toBe(409);
    expect(chain.decide).toHaveBeenCalledTimes(1);
  });

  it("refuses to decide before the hash is on Stellar, and to pay before B accepts", async () => {
    const created = await create();
    chain.commit.mockRejectedValueOnce(new Error("network down"));
    await send(created.id);
    const early = await decide(created.id, true);
    expect(early.status).toBe(409);
    expect((await json<{ code: string }>(early)).code).toBe("not_committed");

    await send(created.id);
    const unpaid = await pay(created.id);
    expect(unpaid.status).toBe(409);
    expect((await json<{ code: string }>(unpaid)).code).toBe("not_accepted");
  });

  it("starts only transfers to a registered exchange's customer", async () => {
    const cases: [Record<string, unknown>, number, string][] = [
      [{ destination: Keypair.random().publicKey() }, 422, "self_hosted"],
      [{ destination: exchangeA.publicKey() }, 422, "own_account"],
      [{ destination: "not an address" }, 400, "bad_destination"],
      [{ beneficiary: "ana" }, 400, "bad_beneficiary"],
      [{ originator: "lucas" }, 400, "bad_originator"],
      [{ amount: "10000.01" }, 400, "bad_amount"],
    ];
    for (const [body, status, code] of cases) {
      const res = await transfersRoute.POST(post(body));
      expect([res.status, (await json<{ code: string }>(res)).code], JSON.stringify(body)).toEqual([status, code]);
    }
    peers.discover.mockRejectedValueOnce(new DiscoveryError("toml_unreachable", "Couldn't fetch the toml: it answered 404."));
    const res = await transfersRoute.POST(post({}));
    expect(res.status).toBe(502);
    expect((await json<{ error: string }>(res)).error).toMatch(/^Couldn't find exchange_b's Travel Rule details\. Couldn't fetch/);
  });
});

describe("Exchange B's inbox", () => {
  function sealed(change: (record: ReturnType<typeof fakeTransferRecord>) => void = () => {}, asset = TREUR) {
    const record = fakeTransferRecord({
      transfer: {
        transferId: "123456789",
        originatingVasp: "exchange_a",
        beneficiaryVasp: "exchange_b",
        amount: "2000.00",
        asset,
        destination: exchangeB.publicKey(),
        network: Networks.TESTNET,
      },
      sourceAccount: exchangeA.publicKey(),
    });
    change(record);
    return sealRecord({
      record,
      senderSecretKey: boxKeyPair(boxA).secretKey,
      recipientPublicKey: boxKeyPair(boxB).publicKey,
    });
  }

  async function deliver(body: unknown): Promise<Response> {
    return inboxRoute.POST(post(body), params("exchange_b") as never);
  }

  it("takes a sealed record once, and the same record again", async () => {
    const { envelope, payloadHash } = sealed();
    const first = await deliver(envelope);
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ received: true, transferId: "123456789", payloadHash: bytesToHex(payloadHash) });
    expect((await deliver(envelope)).status).toBe(201);
    const other = await deliver(sealed().envelope);
    expect(other.status).toBe(409);
  });

  it("refuses what isn't a record for this exchange, or isn't test data", async () => {
    const cases: [unknown, number, string][] = [
      [{ hello: "world" }, 400, "bad_envelope"],
      [{ ...sealed().envelope, to_vasp: "exchange_c" }, 400, "wrong_recipient"],
      [sealed((r) => (r.transfer.destination = Keypair.random().publicKey())).envelope, 422, "wrong_destination"],
      [
        sealed((r) => {
          const ana = r.ivms101.originator.originatorPersons[0]!;
          if ("naturalPerson" in ana) ana.naturalPerson.nationalIdentification!.nationalIdentifier = "12345678Z";
        }).envelope,
        422,
        "not_test_data",
      ],
    ];
    for (const [body, status, code] of cases) {
      const res = await deliver(body);
      expect([res.status, (await json<{ code: string }>(res)).code]).toEqual([status, code]);
    }
  });

  /** Delivers a record for transfer 123456789, commits its hash and accepts it, as A and B would. */
  async function accepted(asset: string) {
    const { envelope, payloadHash } = sealed(undefined, asset);
    const delivered = await deliver(envelope);
    expect(delivered.status, JSON.stringify(await delivered.clone().json())).toBe(201);
    await chain.commit({ exchange: exchangeA, transferId: "123456789", fromVasp: "exchange_a", toVasp: "exchange_b", payloadHash });
    await decide("123456789", true);
  }
  const notice = (tx_hash: string) => ({ type: "payment", transfer_id: "123456789", from_vasp: "exchange_a", tx_hash });

  it("checks a token payment's muxed ID, amount and sender on Stellar before believing it", async () => {
    await accepted(TREUR);
    const base: PaymentFacts = {
      hash: PAY_TX,
      ledger: 9,
      at: "2026-12-29T10:00:20.000Z",
      source: exchangeA.publicKey(),
      memoId: null,
      payments: [{ from: exchangeA.publicKey(), to: exchangeB.publicKey(), asset: TREUR, amount: "2000.0000000", muxedId: "123456789" }],
    };
    const wrong: [Partial<PaymentFacts>, RegExp][] = [
      [{ payments: [{ ...base.payments[0]!, muxedId: "1" }] }, /doesn't name transfer 123456789 in its destination/],
      [{ payments: [{ ...base.payments[0]!, muxedId: null }], memoId: "123456789" }, /doesn't name transfer 123456789 in its destination/],
      [{ payments: [{ ...base.payments[0]!, amount: "1999.9999999" }] }, /pays 1999\.9999999 TREUR, but the record says 2000\.00 TREUR/],
      [{ payments: [{ ...base.payments[0]!, asset: DEMOEUR }] }, /pays 2000\.0000000 DEMOEUR, but the record says 2000\.00 TREUR/],
      [{ payments: [{ ...base.payments[0]!, to: Keypair.random().publicKey() }] }, /pays nothing to exchange_b's account/],
      [{ payments: [{ ...base.payments[0]!, from: Keypair.random().publicKey() }] }, /doesn't come from an account the registry links to exchange_a/],
    ];
    for (const [change, message] of wrong) {
      payments.set(PAY_TX, { ...base, ...change });
      const res = await deliver(notice(PAY_TX));
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(422);
      expect((await json<{ error: string }>(res)).error).toMatch(message);
    }

    payments.set(PAY_TX, base);
    expect((await deliver(notice(PAY_TX))).status).toBe(201);
    expect((await inbox())[0]).toMatchObject({ status: "paid", payment: { txHash: PAY_TX, asset: TREUR } });
  });

  it("checks a DEMOEUR payment's memo, from before the demo token, the same way", async () => {
    await accepted(DEMOEUR);
    const base: PaymentFacts = {
      hash: PAY_TX,
      ledger: 9,
      at: "2026-12-29T10:00:20.000Z",
      source: exchangeA.publicKey(),
      memoId: "123456789",
      payments: [{ from: exchangeA.publicKey(), to: exchangeB.publicKey(), asset: DEMOEUR, amount: "2000.0000000", muxedId: null }],
    };
    const wrong: [Partial<PaymentFacts>, RegExp][] = [
      [{ memoId: "1" }, /memo isn't transfer 123456789/],
      [{ payments: [{ ...base.payments[0]!, amount: "1999.9999999" }] }, /pays 1999\.9999999 DEMOEUR, but the record says 2000\.00 DEMOEUR/],
      [{ payments: [{ ...base.payments[0]!, to: Keypair.random().publicKey() }] }, /pays nothing to exchange_b's account/],
      [{ payments: [{ ...base.payments[0]!, from: Keypair.random().publicKey() }] }, /doesn't come from an account the registry links to exchange_a/],
    ];
    for (const [change, message] of wrong) {
      payments.set(PAY_TX, { ...base, ...change });
      const res = await deliver(notice(PAY_TX));
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(422);
      expect((await json<{ error: string }>(res)).error).toMatch(message);
    }
    expect((await deliver(notice("ab".repeat(32)))).status).toBe(404);

    payments.set(PAY_TX, base);
    const ok = await deliver(notice(PAY_TX));
    expect(ok.status).toBe(201);
    expect((await inbox())[0]).toMatchObject({ status: "paid", payment: { txHash: PAY_TX } });
  });
});

describe("Exchange B's stellar.toml", () => {
  it("publishes the Travel Rule endpoint for the address it was asked on, and B's key", async () => {
    const res = await tomlRoute(new Request("http://127.0.0.1:3100/exchange-b/.well-known/stellar.toml"));
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const toml = readTravelRuleToml(await res.text());
    expect(toml).toMatchObject({
      endpoint: "http://127.0.0.1:3100/api/vasps/exchange_b/inbox",
      orgName: "Exchange B Demo Ltda.",
      networkPassphrase: Networks.TESTNET,
      accounts: [exchangeB.publicKey()],
    });
    expect(toml.encryptionKey).toEqual(boxKeyPair(boxB).publicKey);
  });
});
