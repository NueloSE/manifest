import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import {
  base64ToBytes,
  boxKeyPair,
  bytesToBase64,
  bytesToHex,
  canonicalJson,
  EnvelopeError,
  fakeTransferRecord,
  MAX_CIPHERTEXT_BYTES,
  newBoxSecretKey,
  openEnvelope,
  parseEnvelope,
  payloadHash,
  sealRecord,
  type Envelope,
  type TravelRuleRecord,
} from "../src/index.ts";

const exchangeA = boxKeyPair(new Uint8Array(32).fill(1));
const exchangeB = boxKeyPair(new Uint8Array(32).fill(2));
const mallory = boxKeyPair(new Uint8Array(32).fill(3));
const salt = Uint8Array.from({ length: 32 }, (_, i) => i);
const nonce = Uint8Array.from({ length: 24 }, (_, i) => 100 + i);
const account = (seed: number) => Keypair.fromRawEd25519Seed(Buffer.alloc(32, seed)).publicKey();

function record(): TravelRuleRecord {
  return fakeTransferRecord({
    transfer: {
      transferId: "7314912005118437",
      originatingVasp: "exchange_a",
      beneficiaryVasp: "exchange_b",
      amount: "2000.00",
      asset: `DEMOEUR:${account(12)}`,
      destination: account(11),
      network: "Test SDF Network ; September 2015",
    },
    sourceAccount: account(10),
  });
}

function sealed(overrides: Partial<Parameters<typeof sealRecord>[0]> = {}) {
  return sealRecord({
    record: record(),
    senderSecretKey: exchangeA.secretKey,
    recipientPublicKey: exchangeB.publicKey,
    salt,
    nonce,
    ...overrides,
  });
}

function openAsB(envelope: Envelope) {
  return openEnvelope({ envelope, recipientSecretKey: exchangeB.secretKey, senderPublicKey: exchangeA.publicKey });
}

function expectEnvelopeError(run: () => unknown, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(EnvelopeError);
    expect((error as EnvelopeError).code).toBe(code);
    return;
  }
  throw new Error(`expected EnvelopeError ${code}, but nothing was thrown`);
}

describe("payloadHash", () => {
  it("is SHA-256 of the salt, then the record's canonical JSON", () => {
    const value = { b: "2", a: "1" } as unknown as TravelRuleRecord;
    const expected = createHash("sha256").update(salt).update('{"a":"1","b":"2"}').digest("hex");
    expect(bytesToHex(payloadHash(value, salt))).toBe(expected);
  });

  it("is pinned for Ana's demo record, so any change to the format shows", () => {
    const expected = createHash("sha256").update(salt).update(canonicalJson(record())).digest("hex");
    expect(bytesToHex(payloadHash(record(), salt))).toBe(expected);
    expect(bytesToHex(payloadHash(record(), salt))).toBe(
      "7833b8e38c06b05f86a734d611838a0dba90be55645bbdaa79c32e156d623588",
    );
  });

  it("changes with the salt and with any field of the record", () => {
    const changed = record();
    changed.transfer.amount = "2000.01";
    const other = new Uint8Array(32).fill(9);
    expect(bytesToHex(payloadHash(changed, salt))).not.toBe(bytesToHex(payloadHash(record(), salt)));
    expect(bytesToHex(payloadHash(record(), other))).not.toBe(bytesToHex(payloadHash(record(), salt)));
  });

  it("needs a 32-byte salt", () => {
    expect(() => payloadHash(record(), new Uint8Array(16))).toThrow(/32 bytes/);
  });
});

describe("sealRecord and openEnvelope", () => {
  it("round-trips: B gets the record, the salt and the hash A committed", () => {
    const { envelope, payloadHash: committed, salt: usedSalt } = sealed();
    expect(envelope).toMatchObject({
      version: 1,
      transfer_id: "7314912005118437",
      from_vasp: "exchange_a",
      to_vasp: "exchange_b",
      sender_key: bytesToBase64(exchangeA.publicKey),
      box_nonce: bytesToBase64(nonce),
    });
    const opened = openAsB(JSON.parse(JSON.stringify(envelope)));
    expect(opened.record).toEqual(record());
    expect(bytesToHex(opened.salt)).toBe(bytesToHex(usedSalt));
    expect(bytesToHex(opened.payloadHash)).toBe(bytesToHex(committed));
  });

  it("keeps the record out of the envelope's clear text", () => {
    const { envelope } = sealed();
    expect(JSON.stringify(envelope)).not.toMatch(/Ana|Lucas|TEST/);
  });

  it("draws a fresh salt and nonce each time", () => {
    const first = sealRecord({ record: record(), senderSecretKey: exchangeA.secretKey, recipientPublicKey: exchangeB.publicKey });
    const second = sealRecord({ record: record(), senderSecretKey: exchangeA.secretKey, recipientPublicKey: exchangeB.publicKey });
    expect(bytesToHex(first.salt)).not.toBe(bytesToHex(second.salt));
    expect(first.envelope.box_nonce).not.toBe(second.envelope.box_nonce);
    expect(bytesToHex(first.payloadHash)).not.toBe(bytesToHex(second.payloadHash));
    expect(bytesToHex(openAsB(first.envelope).payloadHash)).toBe(bytesToHex(first.payloadHash));
  });

  it("refuses a ciphertext changed on the way", () => {
    const { envelope } = sealed();
    const bytes = base64ToBytes(envelope.ciphertext)!;
    bytes[20]! ^= 1;
    expectEnvelopeError(() => openAsB({ ...envelope, ciphertext: bytesToBase64(bytes) }), "cannot_decrypt");
  });

  it("refuses an envelope sealed for another exchange", () => {
    const { envelope } = sealed({ recipientPublicKey: mallory.publicKey });
    expectEnvelopeError(() => openAsB(envelope), "cannot_decrypt");
  });

  it("refuses an envelope another party sealed in A's name", () => {
    // Mallory seals with her own key and says it's from exchange_a.
    const { envelope } = sealed({ senderSecretKey: mallory.secretKey });
    expect(envelope.from_vasp).toBe("exchange_a");
    expectEnvelopeError(() => openAsB(envelope), "wrong_sender_key");
    // Naming A's key doesn't help her: the box only opens with the real sender's key.
    expectEnvelopeError(
      () => openAsB({ ...envelope, sender_key: bytesToBase64(exchangeA.publicKey) }),
      "cannot_decrypt",
    );
  });

  it("refuses an envelope whose header doesn't match the record inside", () => {
    const { envelope } = sealed();
    expectEnvelopeError(() => openAsB({ ...envelope, transfer_id: "42" }), "mismatch");
    expectEnvelopeError(() => openAsB({ ...envelope, to_vasp: "exchange_c" }), "mismatch");
  });

  it("refuses an envelope whose box holds something other than a record", () => {
    const { envelope } = sealed({ record: { ...record(), format: "nope" } as unknown as TravelRuleRecord });
    expectEnvelopeError(() => openAsB(envelope), "bad_record");
  });
});

describe("parseEnvelope", () => {
  const good = () => JSON.parse(JSON.stringify(sealed().envelope)) as Record<string, unknown>;

  it("accepts a sealed envelope as JSON", () => {
    expect(parseEnvelope(good())).toEqual(sealed().envelope);
  });

  it("refuses anything else, saying what's wrong", () => {
    const cases: [Record<string, unknown> | unknown, RegExp][] = [
      [null, /JSON object/],
      [{ ...good(), version: 2 }, /version must be 1/],
      [{ ...good(), transfer_id: "0" }, /transfer_id/],
      [{ ...good(), transfer_id: "18446744073709551616" }, /transfer_id/],
      [{ ...good(), from_vasp: "exchange a" }, /from_vasp/],
      [{ ...good(), sender_key: "AAAA" }, /sender_key/],
      [{ ...good(), box_nonce: bytesToBase64(new Uint8Array(12)) }, /box_nonce/],
      [{ ...good(), ciphertext: "not base64!" }, /ciphertext/],
      [{ ...good(), ciphertext: bytesToBase64(new Uint8Array(MAX_CIPHERTEXT_BYTES + 1)) }, /over 64 KB/],
    ];
    for (const [value, message] of cases) {
      expect(() => parseEnvelope(value)).toThrow(message);
    }
  });
});

describe("box keys", () => {
  it("come from a 32-byte secret, raw or base64", () => {
    const secret = newBoxSecretKey();
    expect(base64ToBytes(secret)).toHaveLength(32);
    expect(boxKeyPair(secret).publicKey).toEqual(boxKeyPair(base64ToBytes(secret)!).publicKey);
    expect(() => boxKeyPair("short")).toThrow(/32 bytes/);
  });
});
