// The timeline's steps, and the re-check that compares them with Stellar.
// The re-check reads Stellar through a stand-in here; the real reader is
// lib/recheck-browser.ts, which runs in the browser.

import { describe, expect, it } from "vitest";
import { Asset, Keypair, Networks, StrKey } from "@stellar/stellar-sdk";
import {
  bytesToHex,
  challengeMessage,
  challengeNonce,
  fakeTransferRecord,
  hexToBytes,
  muxedAddress,
  payloadHash,
  signSep53Message,
  type Envelope,
  type OwnershipChallenge,
} from "@manifest/sdk";
import { includesBytes, runChecks, type StellarReader, type TransactionFacts } from "@/lib/recheck";
import { recheckSubject, timelineSteps, type RecheckSubject } from "@/lib/timeline";
import type { InboxEntry, VaspTransfer } from "@/lib/transfer";
import type { Withdrawal } from "@/lib/withdrawal";

const registryId = Asset.native().contractId(Networks.TESTNET);
const exchangeA = Keypair.random().publicKey();
const exchangeB = Keypair.random().publicKey();
const issuer = Keypair.random().publicKey();
const ana = Keypair.random();
const DEMOEUR = `DEMOEUR:${issuer}`;
const DEMOEUR_CONTRACT = new Asset("DEMOEUR", issuer).contractId(Networks.TESTNET);
const WALLET_CODE = "ab".repeat(32);
const PASSKEY_WALLET = StrKey.encodeContract(crypto.getRandomValues(new Uint8Array(32)));
const TOKEN = StrKey.encodeContract(crypto.getRandomValues(new Uint8Array(32)));
const TOKEN_CODE = "ef".repeat(32);
const config = {
  registryId,
  demoeur: { code: "DEMOEUR", issuer, contract: DEMOEUR_CONTRACT },
  passkeyWalletWasmHash: WALLET_CODE,
  demoToken: { code: "TREUR", contract: TOKEN, wasmHash: TOKEN_CODE },
};

const TRANSFER_ID = "10245785653110628094";
const WITHDRAWAL_ID = "12505341077195019008";
const [COMMIT_TX, DECIDE_TX, PAY_TX, PROOF_TX, PAY_W_TX] = ["c1", "d1", "e1", "f1", "a1"].map((b) => b.repeat(32)) as [
  string,
  string,
  string,
  string,
  string,
];

const record = fakeTransferRecord({
  transfer: {
    transferId: TRANSFER_ID,
    originatingVasp: "exchange_a",
    beneficiaryVasp: "exchange_b",
    amount: "2000.00",
    asset: DEMOEUR,
    destination: exchangeB,
    network: Networks.TESTNET,
  },
  sourceAccount: exchangeA,
});
const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
const hash = bytesToHex(payloadHash(record, hexToBytes(salt)!));

// --- Fixtures -------------------------------------------------------------------

function vaspTransfer(overrides: Partial<VaspTransfer> = {}): VaspTransfer {
  return {
    kind: "vasp",
    id: TRANSFER_ID,
    from: "exchange_a",
    to: "exchange_b",
    createdAt: "2026-12-29T10:32:43.000Z",
    amount: "2000.00",
    currency: "EUR",
    destination: exchangeB,
    payout: { asset: "DEMOEUR", amount: "2000.0000000" },
    originator: "ana",
    beneficiary: "lucas",
    counterparty: {
      id: "exchange_b",
      name: "Exchange B",
      homeDomain: "b.example",
      tomlUrl: "https://b.example/.well-known/stellar.toml",
      endpoint: "https://b.example/travel-rule",
      encryptionKey: "AAAA",
    },
    record,
    status: "ready",
    ...overrides,
  };
}

// The envelope's contents don't matter to the timeline.
const sealed = { payloadHash: hash, salt, envelope: {} as Envelope, at: "2026-12-29T10:32:44.000Z" };
const committed = {
  sealed,
  delivery: { at: "2026-12-29T10:32:45.000Z" },
  commit: { txHash: COMMIT_TX, ledger: 100, at: "2026-12-29T10:32:50.000Z" },
  status: "committed" as const,
};

function inboxEntry(overrides: Partial<InboxEntry> = {}): InboxEntry {
  return {
    vasp: "exchange_b",
    transferId: TRANSFER_ID,
    from: "exchange_a",
    receivedAt: "2026-12-29T10:32:45.000Z",
    envelope: sealed.envelope,
    record,
    salt,
    payloadHash: hash,
    senderToml: "https://a.example/.well-known/stellar.toml",
    ...overrides,
  };
}

function withdrawal(overrides: Partial<Withdrawal> = {}): Withdrawal {
  return {
    id: WITHDRAWAL_ID,
    exchange: "exchange_a",
    createdAt: "2026-12-29T10:32:19.000Z",
    amount: "1500.00",
    currency: "EUR",
    destination: ana.publicKey(),
    proofRequired: true,
    status: "waiting_for_proof",
    payout: { asset: "DEMOEUR", amount: "1500.0000000", createsAccount: false },
    ...overrides,
  };
}

const challenge: OwnershipChallenge = {
  exchange: "exchange_a",
  transfer_id: WITHDRAWAL_ID,
  owner: ana.publicKey(),
  amount: "1500.00",
  asset: "EUR",
  expires_at: 1_798_540_939,
};
const issued = {
  challenge,
  nonce: "00",
  message: challengeMessage(challenge),
  authEntry: { entryXdr: "", preimageXdr: "", validUntilLedgerSeq: 1, kind: "v2" as const },
  issuedAt: "2026-12-29T10:32:20.000Z",
};

// --- Steps ------------------------------------------------------------------------

describe("timelineSteps for a withdrawal", () => {
  it("shows what's done and what's still to come", () => {
    const steps = timelineSteps({ kind: "withdrawal", withdrawal: withdrawal() });
    expect(steps.map((s) => [s.key, s.state])).toEqual([
      ["start", "done"],
      ["challenge", "todo"],
      ["proof", "todo"],
      ["payment", "todo"],
    ]);
    expect(steps[0]!.details.join(" ")).toMatch(/above €1,000/);
  });

  it("waits for the wallet once the challenge is out", () => {
    const steps = timelineSteps({ kind: "withdrawal", withdrawal: withdrawal({ challenge: issued }) });
    expect(steps.find((s) => s.key === "proof")?.state).toBe("waiting");
  });

  it("links the proof and the payment transactions once they land", () => {
    const steps = timelineSteps({
      kind: "withdrawal",
      withdrawal: withdrawal({
        status: "paid",
        challenge: issued,
        proof: { method: "onchain", txHash: PROOF_TX, ledger: 90, at: "2026-12-29T10:32:30.000Z" },
        payment: { txHash: PAY_W_TX, ledger: 92, at: "2026-12-29T10:32:36.000Z" },
      }),
    });
    expect(steps.every((s) => s.state === "done" && s.at !== null)).toBe(true);
    expect(steps.map((s) => s.tx?.hash ?? null)).toEqual([null, null, PROOF_TX, PAY_W_TX]);
  });

  it("says a signed message leaves no transaction", () => {
    const steps = timelineSteps({
      kind: "withdrawal",
      withdrawal: withdrawal({ status: "proved", challenge: issued, proof: { method: "message", signature: "sig", at: "2026-12-29T10:32:25.000Z" } }),
    });
    const proof = steps.find((s) => s.key === "proof")!;
    expect(proof.tx).toBeNull();
    expect(proof.details.join(" ")).toMatch(/no transaction/);
    expect(steps.find((s) => s.key === "payment")?.state).toBe("waiting");
  });

  it("skips the proof when the amount needs none", () => {
    const steps = timelineSteps({
      kind: "withdrawal",
      withdrawal: withdrawal({ amount: "500.00", proofRequired: false, status: "no_proof_needed" }),
    });
    expect(steps.map((s) => s.key)).toEqual(["start", "payment"]);
    expect(steps[0]!.details.join(" ")).toMatch(/needs no proof/);
  });
});

describe("timelineSteps for a transfer between exchanges", () => {
  it("lists every step, with those not taken yet still to come", () => {
    const steps = timelineSteps({ kind: "vasp", transfer: vaspTransfer(), inbox: null });
    expect(steps.map((s) => [s.key, s.state])).toEqual([
      ["start", "done"],
      ["found", "done"],
      ["send", "todo"],
      ["commit", "todo"],
      ["decision", "todo"],
      ["payment", "todo"],
    ]);
    expect(steps[0]!.details[0]).toMatch(/From Ana .+ to Lucas .+ at Exchange B/);
  });

  it("waits for the receiver's decision after the commit", () => {
    const steps = timelineSteps({ kind: "vasp", transfer: vaspTransfer(committed), inbox: inboxEntry() });
    expect(steps.find((s) => s.key === "commit")?.tx?.hash).toBe(COMMIT_TX);
    expect(steps.find((s) => s.key === "send")?.details.join(" ")).toMatch(/computed the same hash/);
    expect(steps.find((s) => s.key === "decision")).toMatchObject({ state: "waiting", actor: "Exchange B" });
  });

  it("takes the decision's transaction from the receiver when the sender found none", () => {
    const transfer = vaspTransfer({
      ...committed,
      status: "accepted",
      decision: { accepted: true, txHash: null, ledger: null, at: "2026-12-29T10:32:55.000Z" },
    });
    const inbox = inboxEntry({ decision: { accepted: true, txHash: DECIDE_TX, ledger: 101, at: "2026-12-29T10:32:54.000Z" } });
    const decision = timelineSteps({ kind: "vasp", transfer, inbox }).find((s) => s.key === "decision")!;
    expect(decision).toMatchObject({ state: "done", at: "2026-12-29T10:32:54.000Z", tx: { hash: DECIDE_TX, ledger: 101 } });
    expect(recheckSubject({ kind: "vasp", transfer, inbox })).toMatchObject({ decision: { accepted: true, txHash: DECIDE_TX } });
  });

  it("ends at a rejection, with no payment step", () => {
    const transfer = vaspTransfer({
      ...committed,
      status: "rejected",
      decision: { accepted: false, txHash: DECIDE_TX, ledger: 101, at: "2026-12-29T10:32:55.000Z" },
    });
    const steps = timelineSteps({ kind: "vasp", transfer, inbox: null });
    expect(steps.at(-1)).toMatchObject({ key: "decision", state: "failed", title: "Exchange B rejected the record on Stellar" });
  });

  it("shows the payment, and whether the receiver checked it", () => {
    const paid = vaspTransfer({
      ...committed,
      status: "paid",
      decision: { accepted: true, txHash: DECIDE_TX, ledger: 101, at: "2026-12-29T10:32:55.000Z" },
      payment: { txHash: PAY_TX, ledger: 102, at: "2026-12-29T10:33:00.000Z" },
      paymentNotice: { delivered: false, at: "2026-12-29T10:33:01.000Z", error: "offline" },
    });
    const unheard = timelineSteps({ kind: "vasp", transfer: paid, inbox: inboxEntry() }).at(-1)!;
    expect(unheard).toMatchObject({ key: "payment", state: "done", tx: { hash: PAY_TX } });
    expect(unheard.details.join(" ")).toMatch(/hasn't heard about the payment/);

    const inbox = inboxEntry({ payment: { txHash: PAY_TX, ledger: 102, at: "2026-12-29T10:33:00.000Z", amount: "2000.0000000", asset: DEMOEUR } });
    const checked = timelineSteps({ kind: "vasp", transfer: paid, inbox }).at(-1)!;
    expect(checked.details.join(" ")).toMatch(/checked the payment on Stellar/);
  });
});

// --- The re-check -------------------------------------------------------------------

const transactions: Record<string, TransactionFacts> = {
  [COMMIT_TX]: {
    hash: COMMIT_TX,
    successful: true,
    ledger: 100,
    source: exchangeA,
    memoId: null,
    operations: [{ type: "invoke", contract: registryId, fn: "commit", args: [BigInt(TRANSFER_ID), "exchange_a", "exchange_b", hexToBytes(hash)] }],
    bytes: [new TextEncoder().encode("commit exchange_a exchange_b"), hexToBytes(hash)!],
  },
  [DECIDE_TX]: {
    hash: DECIDE_TX,
    successful: true,
    ledger: 101,
    source: exchangeB,
    memoId: null,
    operations: [{ type: "invoke", contract: registryId, fn: "decide", args: [BigInt(TRANSFER_ID), true] }],
    bytes: [],
  },
  [PAY_TX]: {
    hash: PAY_TX,
    successful: true,
    ledger: 102,
    source: exchangeA,
    memoId: TRANSFER_ID,
    operations: [{ type: "payment", from: exchangeA, to: exchangeB, asset: DEMOEUR, amount: "2000.0000000" }],
    bytes: [],
  },
  [PAY_W_TX]: {
    hash: PAY_W_TX,
    successful: true,
    ledger: 95,
    source: exchangeA,
    memoId: WITHDRAWAL_ID,
    operations: [{ type: "payment", from: exchangeA, to: ana.publicKey(), asset: DEMOEUR, amount: "1500.0000000" }],
    bytes: [],
  },
};

function reader(overrides: Partial<StellarReader> = {}, txs: Record<string, TransactionFacts> = transactions): StellarReader {
  const accounts: Record<string, string> = { [exchangeA]: "exchange_a", [exchangeB]: "exchange_b" };
  return {
    vaspOf: async (account) => accounts[account] ?? null,
    getVasp: async (id) => (id === "exchange_b" ? { homeDomain: "b.example", active: true } : null),
    getTransfer: async () => ({ status: "Accepted", payloadHash: hash, from: "exchange_a", to: "exchange_b" }),
    isCleared: async () => true,
    hasProof: async () => true,
    transaction: async (txHash) => txs[txHash] ?? null,
    contractCode: async (address) =>
      address === PASSKEY_WALLET
        ? { exists: true, wasmHash: WALLET_CODE }
        : address === TOKEN
          ? { exists: true, wasmHash: TOKEN_CODE }
          : { exists: false, wasmHash: null },
    tokenPaid: async () => true,
    ...overrides,
  };
}

const paidTransfer: RecheckSubject = {
  kind: "vasp",
  id: TRANSFER_ID,
  from: "exchange_a",
  to: "exchange_b",
  destination: exchangeB,
  homeDomain: "b.example",
  record,
  salt,
  commitTx: COMMIT_TX,
  decision: { accepted: true, txHash: DECIDE_TX },
  paymentTx: PAY_TX,
};

function statuses(checks: { key: string; status: string }[]) {
  return Object.fromEntries(checks.map((c) => [c.key, c.status]));
}

describe("runChecks for a transfer between exchanges", () => {
  it("passes every check when Stellar agrees with the timeline", async () => {
    const checks = await runChecks(paidTransfer, reader(), config);
    expect(statuses(checks)).toEqual({
      destination: "pass",
      home_domain: "pass",
      hash: "pass",
      commit_tx: "pass",
      decision: "pass",
      decision_tx: "pass",
      payment: "pass",
    });
    expect(checks.find((c) => c.key === "commit_tx")?.detail).toMatch(/None of the record's \d+ personal details/);
    expect(checks.find((c) => c.key === "payment")?.detail).toMatch(/after the acceptance in ledger 101/);
  });

  it("catches a record that isn't the one committed", async () => {
    const changed = structuredClone(record);
    changed.transfer.amount = "20000.00";
    const checks = await runChecks({ ...paidTransfer, record: changed }, reader(), config);
    expect(statuses(checks)).toMatchObject({ hash: "fail", commit_tx: "fail" });
    expect(checks.find((c) => c.key === "hash")?.detail).toMatch(/but Stellar holds/);
  });

  it("names any personal detail found in the commit's bytes", async () => {
    const leaky = structuredClone(transactions);
    leaky[COMMIT_TX]!.bytes.push(new TextEncoder().encode("xx 1991-03-14 xx"));
    const check = (await runChecks(paidTransfer, reader({}, leaky), config)).find((c) => c.key === "commit_tx")!;
    expect(check).toMatchObject({ status: "fail", tx: COMMIT_TX });
    expect(check.detail).toContain("1991-03-14");
  });

  it("fails a payment with another memo, or one made before the acceptance", async () => {
    const wrongMemo = structuredClone(transactions);
    wrongMemo[PAY_TX]!.memoId = "1";
    expect((await runChecks(paidTransfer, reader({}, wrongMemo), config)).find((c) => c.key === "payment")?.detail).toMatch(
      /memo ID is 1, not the transfer ID/,
    );

    const early = structuredClone(transactions);
    early[PAY_TX]!.ledger = 99;
    expect((await runChecks(paidTransfer, reader({}, early), config)).find((c) => c.key === "payment")?.detail).toMatch(
      /before the acceptance/,
    );
  });

  it("fails a decision Stellar doesn't show, or one another account sent", async () => {
    const pending = await runChecks(
      paidTransfer,
      reader({ getTransfer: async () => ({ status: "Committed", payloadHash: hash, from: "exchange_a", to: "exchange_b" }), isCleared: async () => false }),
      config,
    );
    expect(statuses(pending).decision).toBe("fail");

    const forged = structuredClone(transactions);
    forged[DECIDE_TX]!.source = exchangeA;
    const check = (await runChecks(paidTransfer, reader({}, forged), config)).find((c) => c.key === "decision_tx")!;
    expect(check).toMatchObject({ status: "fail" });
    expect(check.detail).toMatch(/not from Exchange B/);
  });

  it("says so when it couldn't ask Stellar, or Stellar doesn't have a transaction yet", async () => {
    const checks = await runChecks(
      paidTransfer,
      reader({ getVasp: async () => Promise.reject(new Error("RPC timed out\nat line 1")) }, {}),
      config,
    );
    expect(checks.find((c) => c.key === "home_domain")).toMatchObject({ status: "unknown", detail: "Couldn't ask Stellar: RPC timed out" });
    expect(checks.find((c) => c.key === "commit_tx")).toMatchObject({ status: "unknown", tx: COMMIT_TX });
  });

  it("checks only what has happened so far", async () => {
    const sent: RecheckSubject = { ...paidTransfer, salt: null, commitTx: null, decision: null, paymentTx: null };
    expect(Object.keys(statuses(await runChecks(sent, reader(), config)))).toEqual(["destination", "home_domain"]);
  });
});

describe("runChecks for a withdrawal", () => {
  const signature = signSep53Message(ana, challengeMessage(challenge));
  const proved: RecheckSubject = recheckSubject({
    kind: "withdrawal",
    withdrawal: withdrawal({
      status: "paid",
      challenge: issued,
      proof: { method: "message", signature, at: "2026-12-29T10:32:25.000Z" },
      payment: { txHash: PAY_W_TX, ledger: 95, at: "2026-12-29T10:32:30.000Z" },
    }),
  });

  it("checks the signature in the browser, and the payment on Stellar", async () => {
    expect(statuses(await runChecks(proved, reader(), config))).toEqual({ self_hosted: "pass", proof: "pass", payment: "pass" });
  });

  it("fails a signature from another key, or a challenge for another wallet", async () => {
    const forged = { ...proved, proof: { method: "message" as const, signature: signSep53Message(Keypair.random(), challengeMessage(challenge)), at: "" } };
    expect(statuses(await runChecks(forged, reader(), config)).proof).toBe("fail");

    const elsewhere = { ...proved, challenge: { ...challenge, owner: exchangeB } } as RecheckSubject;
    const check = (await runChecks(elsewhere, reader(), config)).find((c) => c.key === "proof")!;
    expect(check.detail).toMatch(/names wallet/);
  });

  it("fails a wallet the registry links to an exchange", async () => {
    const checks = await runChecks({ ...proved, destination: exchangeB } as RecheckSubject, reader(), config);
    expect(checks.find((c) => c.key === "self_hosted")).toMatchObject({ status: "fail", detail: expect.stringMatching(/is exchange_b/) });
  });

  it("asks the registry for an on-chain proof, with the nonce recomputed from the challenge", async () => {
    const asked: string[] = [];
    const proofTx: TransactionFacts = {
      hash: PROOF_TX,
      successful: true,
      ledger: 94,
      source: exchangeA,
      memoId: null,
      operations: [],
      bytes: [],
    };
    const onchain = { ...proved, proof: { method: "onchain" as const, txHash: PROOF_TX, ledger: 94, at: "" } } as RecheckSubject;
    const checks = await runChecks(
      onchain,
      reader({ hasProof: async (owner, nonce) => (asked.push(`${owner}:${bytesToHex(nonce)}`), true) }, { ...transactions, [PROOF_TX]: proofTx }),
      config,
    );
    expect(asked).toHaveLength(1);
    expect(statuses(checks)).toMatchObject({ proof: "pass", proof_tx: "fail" }); // the stand-in transaction calls nothing
  });
});

describe("a withdrawal to a passkey wallet", () => {
  const owned = { ...challenge, owner: PASSKEY_WALLET };
  const nonce = bytesToHex(challengeNonce(owned));
  const [PROOF_P_TX, PAY_P_TX] = ["b2", "b3"].map((b) => b.repeat(32)) as [string, string];
  const txs: Record<string, TransactionFacts> = {
    ...transactions,
    [PROOF_P_TX]: {
      hash: PROOF_P_TX,
      successful: true,
      ledger: 94,
      source: exchangeA,
      memoId: null,
      operations: [{ type: "invoke", contract: registryId, fn: "prove_control", args: [PASSKEY_WALLET, hexToBytes(nonce)!] }],
      bytes: [],
    },
    [PAY_P_TX]: {
      hash: PAY_P_TX,
      successful: true,
      ledger: 95,
      source: exchangeA,
      memoId: null,
      operations: [
        { type: "invoke", contract: DEMOEUR_CONTRACT, fn: "transfer", args: [exchangeA, PASSKEY_WALLET, 15_000_000_000n] },
      ],
      bytes: [],
    },
  };
  const paid = withdrawal({
    destination: PASSKEY_WALLET,
    status: "paid",
    challenge: { ...issued, challenge: owned, message: null },
    proof: { method: "onchain", txHash: PROOF_P_TX, ledger: 94, at: "2026-12-29T10:32:25.000Z" },
    payment: { txHash: PAY_P_TX, ledger: 95, at: "2026-12-29T10:32:30.000Z" },
  });
  const subject = recheckSubject({ kind: "withdrawal", withdrawal: paid });

  it("tells the story of a passkey: no memo, and the record ties the payment", () => {
    const steps = timelineSteps({ kind: "withdrawal", withdrawal: paid });
    expect(steps[0]!.title).toMatch(/passkey wallet/);
    expect(steps.find((s) => s.key === "proof")!.details[0]).toMatch(/passkey signed .* the wallet's own contract checked/);
    const payment = steps.find((s) => s.key === "payment")!;
    expect(payment.details.join(" ")).toMatch(/token contract.*can't carry a memo/);
    expect(payment.details.join(" ")).not.toMatch(/memo ID/);
  });

  it("checks the wallet's code, the proof, and a payment through the token contract", async () => {
    expect(statuses(await runChecks(subject, reader({}, txs), config))).toEqual({
      self_hosted: "pass",
      passkey_wallet: "pass",
      proof: "pass",
      proof_tx: "pass",
      payment: "pass",
    });
  });

  it("fails a wallet that runs other code", async () => {
    const other = reader({ contractCode: async () => ({ exists: true, wasmHash: "cd".repeat(32) }) }, txs);
    const check = (await runChecks(subject, other, config)).find((c) => c.key === "passkey_wallet")!;
    expect(check).toMatchObject({ status: "fail", detail: expect.stringMatching(/not the passkey wallet's/) });
    const gone = reader({ contractCode: async () => ({ exists: false, wasmHash: null }) }, txs);
    expect((await runChecks(subject, gone, config)).find((c) => c.key === "passkey_wallet")!.status).toBe("fail");
  });

  it("fails a token payment to someone else, of another amount, or from another account", async () => {
    const payWith = (args: unknown[]) => ({
      ...txs,
      [PAY_P_TX]: { ...txs[PAY_P_TX]!, operations: [{ type: "invoke" as const, contract: DEMOEUR_CONTRACT, fn: "transfer", args }] },
    });
    const outcome = async (args: unknown[]) =>
      (await runChecks(subject, reader({}, payWith(args)), config)).find((c) => c.key === "payment")!;

    expect(await outcome([exchangeA, exchangeB, 15_000_000_000n])).toMatchObject({ status: "fail", detail: expect.stringMatching(/not C/) });
    expect(await outcome([exchangeA, PASSKEY_WALLET, 1n])).toMatchObject({ status: "fail", detail: expect.stringMatching(/not 1500/) });
    expect(await outcome([Keypair.random().publicKey(), PASSKEY_WALLET, 15_000_000_000n])).toMatchObject({
      status: "fail",
      detail: expect.stringMatching(/not from exchange_a/),
    });
    // A transfer on another token contract isn't DEMOEUR.
    const otherToken = {
      ...txs,
      [PAY_P_TX]: {
        ...txs[PAY_P_TX]!,
        operations: [{ type: "invoke" as const, contract: registryId, fn: "transfer", args: [exchangeA, PASSKEY_WALLET, 15_000_000_000n] }],
      },
    };
    expect((await runChecks(subject, reader({}, otherToken), config)).find((c) => c.key === "payment")!.status).toBe("fail");
  });
});

describe("a transfer paid through the demo token", () => {
  const TREUR = `TREUR:${TOKEN}`;
  const tokenRecord = fakeTransferRecord({
    transfer: { ...record.transfer, asset: TREUR },
    sourceAccount: exchangeA,
  });
  const tokenHash = bytesToHex(payloadHash(tokenRecord, hexToBytes(salt)!));
  const destination = muxedAddress(exchangeB, TRANSFER_ID);
  const payWith = (args: unknown[], contract = TOKEN): Record<string, TransactionFacts> => ({
    ...transactions,
    [COMMIT_TX]: {
      ...transactions[COMMIT_TX]!,
      operations: [
        { type: "invoke", contract: registryId, fn: "commit", args: [BigInt(TRANSFER_ID), "exchange_a", "exchange_b", hexToBytes(tokenHash)] },
      ],
    },
    [PAY_TX]: { ...transactions[PAY_TX]!, memoId: null, operations: [{ type: "invoke", contract, fn: "transfer", args }] },
  });
  const txs = payWith([exchangeA, destination, 20_000_000_000n]);
  const tokenReader = (overrides: Partial<StellarReader> = {}, given = txs) =>
    reader(
      { getTransfer: async () => ({ status: "Accepted", payloadHash: tokenHash, from: "exchange_a", to: "exchange_b" }), ...overrides },
      given,
    );
  const subject: RecheckSubject = { ...paidTransfer, record: tokenRecord };
  const outcome = async (given: Record<string, TransactionFacts>, overrides: Partial<StellarReader> = {}) =>
    (await runChecks(subject, tokenReader(overrides, given), config)).find((c) => c.key === "payment")!;

  it("tells how the token checked the registry, and where the transfer ID went", () => {
    const paid = vaspTransfer({
      ...committed,
      record: tokenRecord,
      payout: { asset: "TREUR", amount: "2000.0000000" },
      status: "paid",
      decision: { accepted: true, txHash: DECIDE_TX, ledger: 101, at: "2026-12-29T10:32:55.000Z" },
      payment: { txHash: PAY_TX, ledger: 102, at: "2026-12-29T10:33:00.000Z" },
    });
    const inbox = inboxEntry({
      record: tokenRecord,
      payment: { txHash: PAY_TX, ledger: 102, at: "2026-12-29T10:33:00.000Z", amount: "2000.0000000", asset: TREUR },
    });
    const details = timelineSteps({ kind: "vasp", transfer: paid, inbox }).at(-1)!.details.join(" ");
    expect(details).toMatch(/2,000 TREUR, through the demo token/);
    expect(details).toMatch(/asked the registry on-chain/);
    expect(details).toMatch(/transfer ID as muxed ID/);
    expect(details).toMatch(/the transfer ID in its destination/);
    expect(details).not.toMatch(/memo ID/);
  });

  it("checks the token's call, its paid flag, and the code it runs", async () => {
    const checks = await runChecks(subject, tokenReader(), config);
    expect(statuses(checks)).toEqual({
      destination: "pass",
      home_domain: "pass",
      hash: "pass",
      commit_tx: "pass",
      decision: "pass",
      decision_tx: "pass",
      payment: "pass",
      token_code: "pass",
    });
    const payment = checks.find((c) => c.key === "payment")!.detail;
    expect(payment).toMatch(new RegExp(`muxed ID ${TRANSFER_ID}, the transfer ID`));
    expect(payment).toMatch(/paid\(\d+\) is true/);
    expect(payment).toMatch(/after the acceptance in ledger 101/);
  });

  it("fails a payment that names another transfer, or none", async () => {
    expect(await outcome(payWith([exchangeA, muxedAddress(exchangeB, "1"), 20_000_000_000n]))).toMatchObject({
      status: "fail",
      detail: expect.stringMatching(/names transfer 1, not/),
    });
    expect(await outcome(payWith([exchangeA, exchangeB, 20_000_000_000n]))).toMatchObject({
      status: "fail",
      detail: expect.stringMatching(/names no transfer/),
    });
    expect(await outcome(payWith([exchangeA, muxedAddress(exchangeA, TRANSFER_ID), 20_000_000_000n]))).toMatchObject({
      status: "fail",
      detail: expect.stringMatching(/not G/),
    });
  });

  it("fails another amount, another sender, another token, or an early payment", async () => {
    expect((await outcome(payWith([exchangeA, destination, 1n]))).detail).toMatch(/not 2000\.00 TREUR/);
    expect((await outcome(payWith([Keypair.random().publicKey(), destination, 20_000_000_000n]))).detail).toMatch(/not from exchange_a/);
    expect((await outcome(payWith([exchangeA, destination, 20_000_000_000n], DEMOEUR_CONTRACT))).detail).toMatch(
      /doesn't call transfer on the token/,
    );
    const early = payWith([exchangeA, destination, 20_000_000_000n]);
    early[PAY_TX]!.ledger = 99;
    expect((await outcome(early)).detail).toMatch(/before the acceptance/);
  });

  it("fails when the token hasn't marked the transfer paid", async () => {
    expect(await outcome(txs, { tokenPaid: async () => false })).toMatchObject({
      status: "fail",
      detail: expect.stringMatching(/paid\(\d+\) is false/),
    });
  });

  it("fails a token that runs other code, or isn't there", async () => {
    const other = tokenReader({ contractCode: async () => ({ exists: true, wasmHash: "cd".repeat(32) }) });
    expect((await runChecks(subject, other, config)).find((c) => c.key === "token_code")).toMatchObject({
      status: "fail",
      detail: expect.stringMatching(/not the demo token's/),
    });
    const gone = tokenReader({ contractCode: async () => ({ exists: false, wasmHash: null }) });
    expect((await runChecks(subject, gone, config)).find((c) => c.key === "token_code")!.status).toBe("fail");
  });
});

describe("includesBytes", () => {
  it("finds a run of bytes anywhere, and only a whole one", () => {
    const bytes = new TextEncoder().encode("abc Madrid xyz");
    expect(includesBytes(bytes, new TextEncoder().encode("Madrid"))).toBe(true);
    expect(includesBytes(bytes, new TextEncoder().encode("Madrids"))).toBe(false);
    expect(includesBytes(bytes, new TextEncoder().encode("xyz!"))).toBe(false);
  });
});
