// Story 1 through the real route handlers, with a temporary data folder and a
// stand-in for Stellar (lib/server/chain), so these tests need no network.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Asset, Keypair, Networks, StrKey, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  bytesToBase64,
  challengeMessage,
  challengeNonce,
  bytesToHex,
  createSoftwarePasskey,
  newBoxSecretKey,
  passkeyChallenge,
  RpcBusyError,
  signAuthEntryPreimage,
  signSep53Message,
  verifyAuthEntrySignature,
  type PasskeyAssertion,
} from "@manifest/sdk";
import type { Chain } from "@/lib/server/chain";
import type { IssuedChallenge, Withdrawal } from "@/lib/withdrawal";

const chain = {
  vaspOf: vi.fn<Chain["vaspOf"]>(),
  latestLedger: vi.fn<Chain["latestLedger"]>(),
  accountState: vi.fn<Chain["accountState"]>(),
  submitProveControl: vi.fn<Chain["submitProveControl"]>(),
  pay: vi.fn<Chain["pay"]>(),
  payContract: vi.fn<Chain["payContract"]>(),
  contractCode: vi.fn<Chain["contractCode"]>(),
  deployPasskeyWallet: vi.fn<Chain["deployPasskeyWallet"]>(),
};
vi.mock("@/lib/server/chain", () => ({ getChain: () => chain }));
// connection() needs Next's request scope, which tests don't have.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));

const { POST: createWithdrawal } = await import("@/app/api/withdrawals/route");
const { POST: challengeRoute } = await import("@/app/api/proofs/challenge/route");
const { POST: verifyRoute } = await import("@/app/api/proofs/verify/route");
const { POST: submitRoute } = await import("@/app/api/proofs/submit/route");
const { GET: transferRoute } = await import("@/app/api/transfers/[id]/route");
const { POST: payRoute } = await import("@/app/api/transfers/[id]/pay/route");
const { POST: demoSignRoute } = await import("@/app/api/demo/wallet/sign/route");
const { GET: configRoute } = await import("@/app/api/config/route");
const { POST: passkeyWalletRoute } = await import("@/app/api/passkey-wallets/route");

const registryId = Asset.native().contractId(Networks.TESTNET);
const exchangeA = Keypair.random();
const exchangeB = Keypair.random();
const exchangeABox = newBoxSecretKey();
const exchangeBBox = newBoxSecretKey();
const issuer = Keypair.random();
const ana = Keypair.random();
const PROVE_TX = "aa".repeat(32);
const PAY_TX = "bb".repeat(32);
const DEPLOY_TX = "dd".repeat(32);
const WALLET_CODE = "cc".repeat(32);
const passkeyWallet = StrKey.encodeContract(new Uint8Array(32).fill(9));

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), "manifest-routes-"));
  vi.stubEnv("MANIFEST_DATA_DIR", dataDir);
  vi.stubEnv("MANIFEST_REGISTRY_CONTRACT_ID", registryId);
  vi.stubEnv("EXCHANGE_A_SECRET_KEY", exchangeA.secret());
  vi.stubEnv("EXCHANGE_B_SECRET_KEY", exchangeB.secret());
  vi.stubEnv("EXCHANGE_A_BOX_SECRET_KEY", exchangeABox);
  vi.stubEnv("EXCHANGE_B_BOX_SECRET_KEY", exchangeBBox);
  vi.stubEnv("DEMOEUR_ISSUER", issuer.publicKey());
  vi.stubEnv("DEMO_ANA_SECRET_KEY", ana.secret());
  vi.stubEnv("NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE", Networks.TESTNET);
  vi.stubEnv("MANIFEST_PASSKEY_WALLET_WASM_HASH", WALLET_CODE);
  chain.vaspOf.mockResolvedValue(null);
  chain.latestLedger.mockResolvedValue(1_000);
  chain.accountState.mockResolvedValue({ exists: true, trustsDemoeur: false });
  chain.submitProveControl.mockResolvedValue({ hash: PROVE_TX, ledger: 1_001 });
  chain.pay.mockResolvedValue({ hash: PAY_TX, ledger: 1_002 });
  chain.payContract.mockResolvedValue({ hash: PAY_TX, ledger: 1_002 });
  chain.contractCode.mockResolvedValue({ exists: true, wasmHash: WALLET_CODE });
  chain.deployPasskeyWallet.mockResolvedValue({ address: passkeyWallet, tx: { hash: DEPLOY_TX, ledger: 999 } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

function post(body: unknown): Request {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function startWithdrawal(amount: unknown, destination: string): Promise<Withdrawal> {
  const res = await createWithdrawal(post({ amount, destination }));
  expect(res.status).toBe(201);
  return res.json();
}

async function challengeFor(transferId: string, kind?: string): Promise<IssuedChallenge> {
  const res = await challengeRoute(post({ transferId, kind }));
  expect(res.status).toBe(200);
  return res.json();
}

describe("POST /api/withdrawals", () => {
  it("asks for a proof above €1,000 to a self-hosted wallet, and pays test XLM at the demo rate", async () => {
    const owner = Keypair.random().publicKey();
    const withdrawal = await startWithdrawal("1500", owner);
    expect(withdrawal).toMatchObject({
      exchange: "exchange_a",
      amount: "1500.00",
      currency: "EUR",
      destination: owner,
      proofRequired: true,
      status: "waiting_for_proof",
      payout: { asset: "XLM", amount: "15.0000000", createsAccount: false },
    });
    expect(withdrawal.id).toMatch(/^[1-9]\d*$/);
    expect(BigInt(withdrawal.id) < 2n ** 64n).toBe(true);
    expect(chain.vaspOf).toHaveBeenCalledWith(owner);
  });

  it("needs no proof at exactly €1,000, and needs one a cent above", async () => {
    const owner = Keypair.random().publicKey();
    expect((await startWithdrawal(1000, owner)).status).toBe("no_proof_needed");
    expect((await startWithdrawal("1000.01", owner)).status).toBe("waiting_for_proof");
  });

  it("pays DEMOEUR one to one when the wallet trusts it", async () => {
    chain.accountState.mockResolvedValue({ exists: true, trustsDemoeur: true });
    const withdrawal = await startWithdrawal("1500.00", ana.publicKey());
    expect(withdrawal.payout).toEqual({ asset: "DEMOEUR", amount: "1500.0000000", createsAccount: false });
  });

  it("refuses a wallet that belongs to a registered exchange", async () => {
    chain.vaspOf.mockResolvedValue("exchange_b");
    const res = await createWithdrawal(post({ amount: "1500", destination: Keypair.random().publicKey() }));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "exchange_wallet", error: expect.stringContaining("exchange_b") });
  });

  it("opens a wallet that isn't on testnet yet, if the payout covers the 1 XLM minimum", async () => {
    chain.accountState.mockResolvedValue({ exists: false, trustsDemoeur: false });
    const owner = Keypair.random().publicKey();
    expect((await startWithdrawal("100", owner)).payout).toEqual({
      asset: "XLM",
      amount: "1.0000000",
      createsAccount: true,
    });
    const res = await createWithdrawal(post({ amount: "99.99", destination: owner }));
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("wallet_not_on_testnet");
  });

  it("rejects bad amounts and addresses with a plain message", async () => {
    const owner = Keypair.random().publicKey();
    for (const amount of [0, "-1", "abc", "10000.01", "1.234", null]) {
      const res = await createWithdrawal(post({ amount, destination: owner }));
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("bad_amount");
    }
    for (const destination of ["G123", "C123", 42]) {
      const res = await createWithdrawal(post({ amount: "1500", destination }));
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("bad_destination");
    }
    expect((await createWithdrawal(new Request("http://localhost/api", { method: "POST", body: "not json" }))).status).toBe(400);
  });

  it("says how to set up when the environment lacks the setup values", async () => {
    vi.stubEnv("EXCHANGE_A_SECRET_KEY", "");
    const res = await createWithdrawal(post({ amount: "1500", destination: Keypair.random().publicKey() }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      code: "setup_needed",
      missing: ["EXCHANGE_A_SECRET_KEY"],
      error: expect.stringContaining("npm run setup"),
    });
  });
});

describe("POST /api/proofs/challenge", () => {
  it("binds the challenge to the withdrawal, and builds the message and the prove_control entry from it", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    const issued = await challengeFor(withdrawal.id);

    expect(issued.challenge).toMatchObject({
      exchange: "exchange_a",
      transfer_id: withdrawal.id,
      owner: owner.publicKey(),
      amount: "1500.00",
      asset: "EUR",
    });
    expect(issued.challenge.expires_at - Date.now() / 1000).toBeCloseTo(600, -1);
    expect(issued.nonce).toBe(bytesToHex(challengeNonce(issued.challenge)));
    expect(issued.message).toBe(challengeMessage(issued.challenge));
    expect(issued.authEntry).toMatchObject({ kind: "v2", validUntilLedgerSeq: 1_130 });

    const signature = signAuthEntryPreimage(owner, issued.authEntry.preimageXdr);
    expect(verifyAuthEntrySignature({ address: owner.publicKey(), preimageXdr: issued.authEntry.preimageXdr, signature })).toBe("v2");
    const entry = xdr.SorobanAuthorizationEntry.fromXdr(issued.authEntry.entryXdr, "base64");
    const call = entry.rootInvocation.function;
    if (call.type !== "sorobanAuthorizedFunctionTypeContractFn") throw new Error("expected a contract call");
    expect(call.value.functionName.toString()).toBe("prove_control");
  });

  it("can build the older authorization format for wallets that need it", async () => {
    const withdrawal = await startWithdrawal("1500", Keypair.random().publicKey());
    expect((await challengeFor(withdrawal.id, "legacy")).authEntry.kind).toBe("legacy");
    expect((await challengeRoute(post({ transferId: withdrawal.id, kind: "v3" }))).status).toBe(400);
  });

  it("refuses withdrawals that need no proof, unknown transfers and bad IDs", async () => {
    const small = await startWithdrawal("50", Keypair.random().publicKey());
    expect((await challengeRoute(post({ transferId: small.id }))).status).toBe(409);
    expect((await challengeRoute(post({ transferId: "12345" }))).status).toBe(404);
    expect((await challengeRoute(post({ transferId: "abc" }))).status).toBe(400);
    expect((await challengeRoute(post({ transferId: 12345 }))).status).toBe(400);
  });
});

describe("POST /api/proofs/verify (signed message)", () => {
  it("proves the wallet with the owner's SEP-53 signature", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    const issued = await challengeFor(withdrawal.id);

    const res = await verifyRoute(post({ transferId: withdrawal.id, signature: signSep53Message(owner, issued.message!) }));
    expect(res.status).toBe(200);
    const proved: Withdrawal = await res.json();
    expect(proved.status).toBe("proved");
    expect(proved.proof).toMatchObject({ method: "message" });
    expect(chain.submitProveControl).not.toHaveBeenCalled();
  });

  it("rejects another wallet's signature and keeps waiting", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    const issued = await challengeFor(withdrawal.id);

    const forged = signSep53Message(Keypair.random(), issued.message!);
    const res = await verifyRoute(post({ transferId: withdrawal.id, signature: forged }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("bad_signature");
    const current: Withdrawal = await (await transferRoute(post({}), params(withdrawal.id))).json();
    expect(current.status).toBe("waiting_for_proof");
  });

  it("rejects a signature over a challenge that a newer one replaced", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    const first = await challengeFor(withdrawal.id);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 5_000 });
    await challengeFor(withdrawal.id);

    const res = await verifyRoute(post({ transferId: withdrawal.id, signature: signSep53Message(owner, first.message!) }));
    expect(res.status).toBe(400);
  });

  it("rejects a valid signature after the challenge expires", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    const issued = await challengeFor(withdrawal.id);
    vi.useFakeTimers({ toFake: ["Date"], now: (issued.challenge.expires_at + 1) * 1000 });

    const res = await verifyRoute(post({ transferId: withdrawal.id, signature: signSep53Message(owner, issued.message!) }));
    expect(res.status).toBe(410);
    expect((await res.json()).code).toBe("expired");
  });
});

describe("POST /api/proofs/submit (on-chain)", () => {
  it("sends prove_control with the owner's signed entry, and records the transaction", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    const issued = await challengeFor(withdrawal.id);

    const signature = signAuthEntryPreimage(owner, issued.authEntry.preimageXdr);
    const res = await submitRoute(post({ transferId: withdrawal.id, signature }));
    expect(res.status).toBe(200);
    const proved: Withdrawal = await res.json();
    expect(proved).toMatchObject({ status: "proved", proof: { method: "onchain", txHash: PROVE_TX, ledger: 1_001 } });
    expect(proved).not.toHaveProperty("busy");

    expect(chain.submitProveControl).toHaveBeenCalledTimes(1);
    const sent = chain.submitProveControl.mock.calls[0]![0];
    expect(sent.owner).toBe(owner.publicKey());
    expect(bytesToHex(sent.nonce)).toBe(issued.nonce);
    const credentials = sent.signedEntry.credentials;
    if (credentials.type !== "sorobanCredentialsAddressV2") throw new Error(`unexpected ${credentials.type}`);
    expect(credentials.value.signatureExpirationLedger).toBe(issued.authEntry.validUntilLedgerSeq);
  });

  it("rejects a wrong signature before anything reaches the network", async () => {
    const withdrawal = await startWithdrawal("1500", Keypair.random().publicKey());
    const issued = await challengeFor(withdrawal.id);
    const forged = signAuthEntryPreimage(Keypair.random(), issued.authEntry.preimageXdr);

    const res = await submitRoute(post({ transferId: withdrawal.id, signature: forged }));
    expect(res.status).toBe(400);
    expect(chain.submitProveControl).not.toHaveBeenCalled();
  });

  it("reports a network failure in plain words, and lets the customer retry", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    const issued = await challengeFor(withdrawal.id);
    const signature = signAuthEntryPreimage(owner, issued.authEntry.preimageXdr);
    chain.submitProveControl.mockRejectedValueOnce(new Error("The network refused the transaction: TRY_AGAIN_LATER"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const failed = await submitRoute(post({ transferId: withdrawal.id, signature }));
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ code: "network", error: expect.stringContaining("Try again") });

    const retried = await submitRoute(post({ transferId: withdrawal.id, signature }));
    expect(retried.status).toBe(200);
    expect(chain.submitProveControl).toHaveBeenCalledTimes(2);
  });

  it("answers 503 in plain words while Stellar testnet's RPC is busy, and lets the customer retry", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    const issued = await challengeFor(withdrawal.id);
    const signature = signAuthEntryPreimage(owner, issued.authEntry.preimageXdr);
    chain.submitProveControl.mockRejectedValueOnce(new RpcBusyError());

    const busy = await submitRoute(post({ transferId: withdrawal.id, signature }));
    expect(busy.status).toBe(503);
    expect(await busy.json()).toEqual({
      code: "network_busy",
      error: "Stellar testnet is busy right now. Try again in a moment.",
    });

    const retried = await submitRoute(post({ transferId: withdrawal.id, signature }));
    expect(retried.status).toBe(200);
  });

  it("answers 503, not 500, when a busy RPC's raw answer reaches a route", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    // What testnet's RPC threw on 29 Dec 2026: a JSON-RPC error object, not an Error.
    chain.latestLedger.mockRejectedValueOnce({ code: -32004, message: "preflight queue full; retry later" });

    const res = await challengeRoute(post({ transferId: withdrawal.id }));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("network_busy");
  });

  it("explains when the proof is already on-chain", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    const issued = await challengeFor(withdrawal.id);
    chain.submitProveControl.mockRejectedValueOnce(new Error("simulation failed: HostError: Error(Contract, #2)"));

    const res = await submitRoute(post({ transferId: withdrawal.id, signature: signAuthEntryPreimage(owner, issued.authEntry.preimageXdr) }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("already_on_chain");
  });
});

describe("POST /api/proofs/submit when the wallet can't authorize", () => {
  it("explains that an on-chain proof needs the wallet on testnet", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    const issued = await challengeFor(withdrawal.id);
    chain.submitProveControl.mockRejectedValueOnce(new Error("simulation failed: HostError: Error(Auth, InvalidAction)"));

    const res = await submitRoute(post({ transferId: withdrawal.id, signature: signAuthEntryPreimage(owner, issued.authEntry.preimageXdr) }));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "wallet_cannot_authorize", error: expect.stringContaining("signed message") });
  });
});

describe("POST /api/transfers/[id]/pay", () => {
  it("waits for the proof before paying", async () => {
    const withdrawal = await startWithdrawal("1500", Keypair.random().publicKey());
    const res = await payRoute(post({}), params(withdrawal.id));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("proof_needed");
    expect(chain.pay).not.toHaveBeenCalled();
  });

  it("pays a proved wallet once, with the transfer ID as memo ID", async () => {
    const owner = Keypair.random();
    const withdrawal = await startWithdrawal("1500", owner.publicKey());
    const issued = await challengeFor(withdrawal.id);
    await verifyRoute(post({ transferId: withdrawal.id, signature: signSep53Message(owner, issued.message!) }));

    const paid: Withdrawal = await (await payRoute(post({}), params(withdrawal.id))).json();
    expect(paid).toMatchObject({ status: "paid", payment: { txHash: PAY_TX, ledger: 1_002 } });
    expect(chain.pay).toHaveBeenCalledWith({
      destination: owner.publicKey(),
      payout: { asset: "XLM", amount: "15.0000000", createsAccount: false },
      memoId: withdrawal.id,
    });

    const again = await payRoute(post({}), params(withdrawal.id));
    expect(again.status).toBe(200);
    expect(chain.pay).toHaveBeenCalledTimes(1);
  });

  it("pays at once when no proof is needed, opening the wallet if it appeared meanwhile", async () => {
    chain.accountState.mockResolvedValueOnce({ exists: false, trustsDemoeur: false });
    const withdrawal = await startWithdrawal("500", Keypair.random().publicKey());
    expect(withdrawal.payout.createsAccount).toBe(true);

    const paid: Withdrawal = await (await payRoute(post({}), params(withdrawal.id))).json();
    expect(paid.status).toBe("paid");
    expect(chain.pay.mock.calls[0]![0].payout).toEqual({ asset: "XLM", amount: "5.0000000", createsAccount: false });
  });
});

describe("the demo wallet", () => {
  it("runs story 1 end to end for Ana: on-chain proof, then payment in DEMOEUR", async () => {
    chain.accountState.mockResolvedValue({ exists: true, trustsDemoeur: true });
    const withdrawal = await startWithdrawal("1500", ana.publicKey());
    await challengeFor(withdrawal.id);

    const signed = await (await demoSignRoute(post({ transferId: withdrawal.id, method: "onchain" }))).json();
    expect(signed.address).toBe(ana.publicKey());
    const proved: Withdrawal = await (await submitRoute(post({ transferId: withdrawal.id, signature: signed.signature }))).json();
    expect(proved.status).toBe("proved");

    const paid: Withdrawal = await (await payRoute(post({}), params(withdrawal.id))).json();
    expect(paid.status).toBe("paid");
    expect(paid.payout.asset).toBe("DEMOEUR");
  });

  it("signs the message too", async () => {
    const withdrawal = await startWithdrawal("1500", ana.publicKey());
    await challengeFor(withdrawal.id);
    const signed = await (await demoSignRoute(post({ transferId: withdrawal.id, method: "message" }))).json();
    const res = await verifyRoute(post({ transferId: withdrawal.id, signature: signed.signature }));
    expect((await res.json()).status).toBe("proved");
  });

  it("signs only for withdrawals to its own wallet", async () => {
    const withdrawal = await startWithdrawal("1500", Keypair.random().publicKey());
    await challengeFor(withdrawal.id);
    const res = await demoSignRoute(post({ transferId: withdrawal.id, method: "onchain" }));
    expect(res.status).toBe(403);
  });
});

describe("passkey wallets", () => {
  /** The passkey's answer as the page sends it: base64 fields, with the signature DER-encoded or not. */
  function sent(assertion: PasskeyAssertion) {
    return {
      authenticatorData: bytesToBase64(assertion.authenticatorData),
      clientDataJson: bytesToBase64(assertion.clientDataJson),
      signature: bytesToBase64(assertion.signature),
    };
  }

  async function provedWithPasskey() {
    const passkey = await createSoftwarePasskey();
    const withdrawal = await startWithdrawal("1500", passkeyWallet);
    const issued = await challengeFor(withdrawal.id);
    const assertion = await passkey.sign(passkeyChallenge(issued.authEntry.preimageXdr));
    const res = await submitRoute(post({ transferId: withdrawal.id, passkey: sent(assertion) }));
    return { withdrawal, issued, assertion, res };
  }

  it("deploys a wallet for a passkey's public key", async () => {
    const passkey = await createSoftwarePasskey();
    const res = await passkeyWalletRoute(post({ publicKey: bytesToHex(passkey.publicKey) }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ address: passkeyWallet, txHash: DEPLOY_TX });
    expect(chain.deployPasskeyWallet).toHaveBeenCalledWith(passkey.publicKey);
  });

  it("refuses anything but an uncompressed P-256 public key", async () => {
    const passkey = await createSoftwarePasskey();
    const offCurve = passkey.publicKey.slice();
    offCurve[64] = offCurve[64]! ^ 1;
    for (const publicKey of [bytesToHex(offCurve), bytesToHex(passkey.publicKey.subarray(0, 33)), "zz", 42, undefined]) {
      const res = await passkeyWalletRoute(post({ publicKey }));
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("bad_public_key");
    }
    expect(chain.deployPasskeyWallet).not.toHaveBeenCalled();
  });

  it("pays a passkey wallet in DEMOEUR, and asks it for a proof above €1,000", async () => {
    const withdrawal = await startWithdrawal("1500", passkeyWallet);
    expect(withdrawal).toMatchObject({
      destination: passkeyWallet,
      status: "waiting_for_proof",
      payout: { asset: "DEMOEUR", amount: "1500.0000000", createsAccount: false },
    });
    expect(chain.contractCode).toHaveBeenCalledWith(passkeyWallet);
    expect(chain.accountState).not.toHaveBeenCalled();
    // A contract can't sign a message, so the challenge has none.
    expect((await challengeFor(withdrawal.id)).message).toBeNull();
  });

  it("refuses contracts that aren't passkey wallets, and wallets not on testnet", async () => {
    chain.contractCode.mockResolvedValueOnce({ exists: true, wasmHash: "ee".repeat(32) });
    let res = await createWithdrawal(post({ amount: "500", destination: registryId }));
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("not_passkey_wallet");

    chain.contractCode.mockResolvedValueOnce({ exists: false, wasmHash: null });
    res = await createWithdrawal(post({ amount: "500", destination: passkeyWallet }));
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("wallet_not_on_testnet");
  });

  it("proves control with the passkey's answer, which goes into the entry as the wallet's Signature struct", async () => {
    const { issued, assertion, res } = await provedWithPasskey();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "proved", proof: { method: "onchain", txHash: PROVE_TX } });

    const call = chain.submitProveControl.mock.calls[0]![0];
    expect(call.owner).toBe(passkeyWallet);
    expect(bytesToHex(call.nonce)).toBe(issued.nonce);
    const credentials = call.signedEntry.credentials;
    if (credentials.type !== "sorobanCredentialsAddressV2") throw new Error(`unexpected ${credentials.type}`);
    expect(credentials.value.signatureExpirationLedger).toBe(issued.authEntry.validUntilLedgerSeq);
    const struct = scValToNative(credentials.value.signature) as Record<string, Uint8Array>;
    expect(new Uint8Array(struct.signature!)).toEqual(assertion.signature);
    expect(new Uint8Array(struct.client_data_json!)).toEqual(assertion.clientDataJson);
  });

  it("accepts the signature DER-encoded, as browsers return it", async () => {
    const passkey = await createSoftwarePasskey();
    const withdrawal = await startWithdrawal("1500", passkeyWallet);
    const issued = await challengeFor(withdrawal.id);
    const assertion = await passkey.sign(passkeyChallenge(issued.authEntry.preimageXdr));
    const integer = (bytes: Uint8Array) => {
      let value = Array.from(bytes);
      while (value.length > 1 && value[0] === 0 && value[1]! < 0x80) value = value.slice(1);
      if (value[0]! >= 0x80) value = [0, ...value];
      return [0x02, value.length, ...value];
    };
    const body = [...integer(assertion.signature.subarray(0, 32)), ...integer(assertion.signature.subarray(32))];
    const der = Uint8Array.from([0x30, body.length, ...body]);

    const res = await submitRoute(post({ transferId: withdrawal.id, passkey: { ...sent(assertion), signature: bytesToBase64(der) } }));
    expect(res.status).toBe(200);
    const struct = scValToNative(
      (chain.submitProveControl.mock.calls[0]![0].signedEntry.credentials as { value: { signature: xdr.ScVal } }).value.signature,
    ) as Record<string, Uint8Array>;
    expect(new Uint8Array(struct.signature!)).toEqual(assertion.signature);
  });

  it("refuses an answer for another challenge, or a signature for a passkey wallet, before the network", async () => {
    const passkey = await createSoftwarePasskey();
    const withdrawal = await startWithdrawal("1500", passkeyWallet);
    await challengeFor(withdrawal.id);
    const stale = await passkey.sign(new Uint8Array(32).fill(1));

    let res = await submitRoute(post({ transferId: withdrawal.id, passkey: sent(stale) }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("bad_signature");

    res = await submitRoute(post({ transferId: withdrawal.id, signature: "AA".repeat(44) }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("passkey_needed");

    res = await submitRoute(post({ transferId: withdrawal.id, passkey: { authenticatorData: "", clientDataJson: "x" } }));
    expect(res.status).toBe(400);
    expect(chain.submitProveControl).not.toHaveBeenCalled();
  });

  it("asks a normal account for its signature, not a passkey's answer", async () => {
    const passkey = await createSoftwarePasskey();
    const withdrawal = await startWithdrawal("1500", Keypair.random().publicKey());
    const issued = await challengeFor(withdrawal.id);
    const assertion = await passkey.sign(passkeyChallenge(issued.authEntry.preimageXdr));
    const res = await submitRoute(post({ transferId: withdrawal.id, passkey: sent(assertion) }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("signature_needed");
  });

  it("explains when the wallet's own check refuses the passkey", async () => {
    chain.submitProveControl.mockRejectedValueOnce(
      new Error("simulation failed: HostError: Error(Crypto, InvalidInput) ... Error(Auth, InvalidAction)"),
    );
    const { res } = await provedWithPasskey();
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "wallet_cannot_authorize", error: expect.stringContaining("passkey") });
  });

  it("pays through the token contract, with no memo", async () => {
    const { withdrawal } = await provedWithPasskey();
    const paid: Withdrawal = await (await payRoute(post({}), params(withdrawal.id))).json();
    expect(paid).toMatchObject({ status: "paid", payment: { txHash: PAY_TX } });
    expect(chain.payContract).toHaveBeenCalledWith({ destination: passkeyWallet, amount: "1500.0000000" });
    expect(chain.pay).not.toHaveBeenCalled();
    expect(chain.accountState).not.toHaveBeenCalled();
  });
});

describe("GET /api/transfers/[id] and /api/config", () => {
  it("returns a transfer's state, and 404 for an unknown one", async () => {
    const withdrawal = await startWithdrawal("1500", Keypair.random().publicKey());
    const res = await transferRoute(post({}), params(withdrawal.id));
    expect(await res.json()).toEqual(withdrawal);
    expect((await transferRoute(post({}), params("999"))).status).toBe(404);
  });

  it("describes the deployment with public values only", async () => {
    const res = await configRoute();
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({
      ready: true,
      registryId,
      exchange: { id: "exchange_a", account: exchangeA.publicKey() },
      exchangeB: { id: "exchange_b", account: exchangeB.publicKey() },
      demoWallet: { address: ana.publicKey() },
      demoeur: {
        code: "DEMOEUR",
        issuer: issuer.publicKey(),
        contract: new Asset("DEMOEUR", issuer.publicKey()).contractId(Networks.TESTNET),
      },
      passkeyWalletWasmHash: WALLET_CODE,
    });
    for (const secret of [exchangeA.secret(), exchangeB.secret(), ana.secret(), exchangeABox, exchangeBBox]) {
      expect(text).not.toContain(secret);
    }
  });

  it("says when setup hasn't run", async () => {
    vi.stubEnv("MANIFEST_REGISTRY_CONTRACT_ID", "");
    expect(await (await configRoute()).json()).toMatchObject({ ready: false, missing: ["MANIFEST_REGISTRY_CONTRACT_ID"] });
  });
});
