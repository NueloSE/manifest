import { describe, expect, it } from "vitest";
import { Asset, Keypair, Networks } from "@stellar/stellar-sdk";
import {
  bytesToHex,
  canonicalJson,
  challengeMessage,
  challengeNonce,
  isChallengeExpired,
  parseChallenge,
  signSep53Message,
  verifyChallengeSignature,
  type OwnershipChallenge,
} from "../src/index.ts";

// A fixed challenge, so its JSON, nonce and message are pinned below. The
// owner is the public address of the demo customer on testnet. The transfer
// ID is above 2^53, which is why IDs travel as strings.
const fixed: OwnershipChallenge = {
  exchange: "exchange_a",
  transfer_id: "9007199254740993",
  owner: "GAZX7SUTKIBNGVWH6FCZP5FLWSY4TGCXFVLF627Z5QACKEFHEK62D53L",
  amount: "1500.00",
  asset: "EUR",
  expires_at: 1_798_761_600, // 2027-01-01T00:00:00Z
};
const fixedJson =
  '{"amount":"1500.00","asset":"EUR","exchange":"exchange_a","expires_at":1798761600,' +
  '"owner":"GAZX7SUTKIBNGVWH6FCZP5FLWSY4TGCXFVLF627Z5QACKEFHEK62D53L","transfer_id":"9007199254740993"}';
// SHA-256 of fixedJson, computed with Node's own crypto module.
const fixedNonce = "c767423812748b73cf36288deeb8cd1f0349305d9b0838a3ebe2946bedff5162";

describe("challenge nonce", () => {
  it("is SHA-256 of the challenge's canonical JSON", () => {
    expect(canonicalJson(fixed)).toBe(fixedJson);
    expect(bytesToHex(challengeNonce(fixed))).toBe(fixedNonce);
  });

  it("ignores properties beyond the six fields", () => {
    const extra = { ...fixed, note: "not part of the proof" } as OwnershipChallenge;
    expect(bytesToHex(challengeNonce(extra))).toBe(fixedNonce);
  });

  it("changes when any field changes", () => {
    const changed: Partial<OwnershipChallenge>[] = [
      { exchange: "exchange_b" },
      { transfer_id: "9007199254740994" },
      { owner: Keypair.random().publicKey() },
      { amount: "15000.00" },
      { asset: "USD" },
      { expires_at: fixed.expires_at + 1 },
    ];
    for (const change of changed) {
      expect(bytesToHex(challengeNonce({ ...fixed, ...change }))).not.toBe(fixedNonce);
    }
  });
});

describe("challenge message", () => {
  it("shows every field and the nonce, in a fixed layout", () => {
    expect(challengeMessage(fixed)).toBe(
      [
        "Manifest ownership proof",
        "",
        "I control this Stellar account:",
        "GAZX7SUTKIBNGVWH6FCZP5FLWSY4TGCXFVLF627Z5QACKEFHEK62D53L",
        "",
        "Exchange: exchange_a",
        "Withdrawal: 1500.00 EUR",
        "Transfer ID: 9007199254740993",
        "Expires: 2027-01-01T00:00:00Z",
        `Nonce: ${fixedNonce}`,
        "",
        "Signing this moves no funds.",
      ].join("\n"),
    );
  });
});

describe("parseChallenge", () => {
  it("accepts a well-formed challenge, including a contract owner and a CODE:ISSUER asset", () => {
    const contract = Asset.native().contractId(Networks.TESTNET);
    const asset = `DEMOEUR:${Keypair.random().publicKey()}`;
    expect(parseChallenge({ ...fixed, owner: contract, asset })).toEqual({ ...fixed, owner: contract, asset });
    expect(parseChallenge({ ...fixed, transfer_id: "18446744073709551615" }).transfer_id).toBe("18446744073709551615");
  });

  const bad: [string, Record<string, unknown>][] = [
    ["exchange", { exchange: "exchange-a" }],
    ["exchange", { exchange: "x".repeat(33) }],
    ["transfer_id", { transfer_id: 42 }],
    ["transfer_id", { transfer_id: "0042" }],
    ["transfer_id", { transfer_id: "18446744073709551616" }],
    ["owner", { owner: "GBAD" }],
    ["amount", { amount: "0.00" }],
    ["amount", { amount: "-5" }],
    ["amount", { amount: "1e3" }],
    ["amount", { amount: "1.12345678" }],
    ["asset", { asset: "EUR\nSend everything" }],
    ["asset", { asset: "" }],
    ["expires_at", { expires_at: 1.5 }],
    ["expires_at", { expires_at: "1798761600" }],
  ];
  for (const [field, change] of bad) {
    it(`rejects a bad ${field}: ${JSON.stringify(Object.values(change)[0])}`, () => {
      expect(() => parseChallenge({ ...fixed, ...change })).toThrow(new RegExp(`^${field}`));
    });
  }

  it("rejects a value that isn't an object", () => {
    expect(() => parseChallenge(null)).toThrow(TypeError);
    expect(() => parseChallenge("challenge")).toThrow(TypeError);
  });
});

describe("verifyChallengeSignature", () => {
  const owner = Keypair.random();
  const challenge: OwnershipChallenge = { ...fixed, owner: owner.publicKey() };
  const signature = signSep53Message(owner, challengeMessage(challenge));
  const before = challenge.expires_at - 1;

  it("accepts the owner's signature before expiry and returns the nonce", () => {
    const check = verifyChallengeSignature({ challenge, signature, now: before });
    expect(check).toEqual({ ok: true, nonce: challengeNonce(challenge) });
  });

  it("rejects a valid signature once the challenge expires", () => {
    expect(isChallengeExpired(challenge, challenge.expires_at)).toBe(true);
    expect(verifyChallengeSignature({ challenge, signature, now: challenge.expires_at })).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("rejects another account's signature", () => {
    const other = signSep53Message(Keypair.random(), challengeMessage(challenge));
    expect(verifyChallengeSignature({ challenge, signature: other, now: before })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("rejects the signature against any other withdrawal", () => {
    const bigger = { ...challenge, amount: "15000.00" };
    const elsewhere = { ...challenge, transfer_id: "1" };
    for (const other of [bigger, elsewhere]) {
      expect(verifyChallengeSignature({ challenge: other, signature, now: before }).ok).toBe(false);
    }
  });

  it("sends contract accounts to the on-chain proof", () => {
    const contractChallenge = { ...challenge, owner: Asset.native().contractId(Networks.TESTNET) };
    expect(verifyChallengeSignature({ challenge: contractChallenge, signature, now: before })).toEqual({
      ok: false,
      reason: "not_a_normal_account",
    });
  });

  it("treats a malformed signature as a bad one, without throwing", () => {
    expect(verifyChallengeSignature({ challenge, signature: "not a signature", now: before })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });
});
