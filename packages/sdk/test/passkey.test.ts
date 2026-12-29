import { generateKeyPairSync, sign as nodeSign, webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Asset, Keypair, Networks, StrKey, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  attachPasskeySignature,
  base64ToBytes,
  base64url,
  buildProveControlEntry,
  bytesToHex,
  clientDataMatches,
  createSoftwarePasskey,
  isP256PublicKey,
  lowS,
  passkeyChallenge,
  passkeyPublicKeyFromSpki,
  passkeySignatureScVal,
  passkeyWalletAddress,
  rawSignatureFromDer,
  sha256,
  userWasPresent,
  type AuthEntryKind,
} from "../src/index.ts";

const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const networkPassphrase = Networks.TESTNET;
const registryId = Asset.native().contractId(networkPassphrase);
const wallet = StrKey.encodeContract(new Uint8Array(32).fill(7));

async function p256Keys() {
  const keys = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await webcrypto.subtle.exportKey("raw", keys.publicKey));
  const spki = new Uint8Array(await webcrypto.subtle.exportKey("spki", keys.publicKey));
  return { keys, raw, spki };
}

function sValue(signature: Uint8Array): bigint {
  return BigInt(`0x${bytesToHex(signature.subarray(32))}`);
}

/** Verifies a 64-byte r||s signature with WebCrypto, which accepts both forms of s. */
async function verifies(publicKey: CryptoKey, signature: Uint8Array, message: Uint8Array): Promise<boolean> {
  return webcrypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, signature, message);
}

describe("passkey public keys", () => {
  it("reads the point from what getPublicKey() returns", async () => {
    const { raw, spki } = await p256Keys();
    expect(passkeyPublicKeyFromSpki(spki)).toEqual(raw);
    expect(isP256PublicKey(raw)).toBe(true);
  });

  it("refuses a key that isn't P-256", () => {
    const ed25519 = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" });
    expect(() => passkeyPublicKeyFromSpki(new Uint8Array(ed25519))).toThrow("P-256");
    const rsa = generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey.export({ format: "der", type: "spki" });
    expect(() => passkeyPublicKeyFromSpki(new Uint8Array(rsa))).toThrow("P-256");
  });

  it("refuses a point that isn't on the curve", async () => {
    const { raw, spki } = await p256Keys();
    const offCurve = raw.slice();
    offCurve[64] = offCurve[64]! ^ 1;
    expect(isP256PublicKey(offCurve)).toBe(false);
    const badSpki = spki.slice();
    badSpki[spki.length - 1] = badSpki[spki.length - 1]! ^ 1;
    expect(() => passkeyPublicKeyFromSpki(badSpki)).toThrow("isn't a point on P-256");
    // Compressed points and other lengths are refused too.
    expect(isP256PublicKey(Uint8Array.of(0x02, ...raw.subarray(1, 33)))).toBe(false);
    expect(isP256PublicKey(Uint8Array.of(0x03, ...raw.subarray(1)))).toBe(false);
  });
});

describe("passkey signatures", () => {
  it("converts a DER signature to r||s that still verifies, with s low", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const verifyKey = await webcrypto.subtle.importKey(
      "spki",
      publicKey.export({ format: "der", type: "spki" }),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    // Enough signatures to see short r or s values and high s values.
    let sawHigh = false;
    for (let i = 0; i < 40; i++) {
      const message = new TextEncoder().encode(`message ${i}`);
      const der = new Uint8Array(nodeSign("sha256", message, { key: privateKey, dsaEncoding: "der" }));
      const p1363 = new Uint8Array(nodeSign("sha256", message, { key: privateKey, dsaEncoding: "ieee-p1363" }));
      if (sValue(p1363) > N / 2n) sawHigh = true;

      const raw = rawSignatureFromDer(der);
      expect(raw).toHaveLength(64);
      expect(sValue(raw) <= N / 2n).toBe(true);
      expect(await verifies(verifyKey, raw, message)).toBe(true);
    }
    expect(sawHigh).toBe(true);
  });

  it("flips a high s to n - s, and leaves a low s alone", () => {
    const r = new Uint8Array(32).fill(1);
    const withS = (s: bigint) => Uint8Array.from([...r, ...Buffer.from(s.toString(16).padStart(64, "0"), "hex")]);
    const flipped = lowS(withS(N - 5n));
    expect(sValue(flipped)).toBe(5n);
    expect(flipped.subarray(0, 32)).toEqual(r);
    expect(lowS(withS(5n))).toEqual(withS(5n));
    expect(lowS(withS(N / 2n))).toEqual(withS(N / 2n));
    // s must be from 1 to n - 1.
    expect(() => lowS(withS(0n))).toThrow("out of range");
    expect(() => lowS(withS(N))).toThrow("out of range");
  });

  it("refuses anything that isn't DER", () => {
    expect(() => rawSignatureFromDer(new Uint8Array(64))).toThrow("DER");
    expect(() => rawSignatureFromDer(Uint8Array.of(0x30, 0x02, 0x02, 0x00))).toThrow("DER");
    // A trailing byte after the sequence.
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const der = new Uint8Array(nodeSign("sha256", Uint8Array.of(1), { key: privateKey, dsaEncoding: "der" }));
    expect(() => rawSignatureFromDer(Uint8Array.of(...der, 0))).toThrow("DER");
  });
});

describe("the challenge", () => {
  it("is SHA-256 of the authorization's preimage", () => {
    const entry = buildProveControlEntry({
      contractId: registryId,
      owner: wallet,
      nonce: sha256("a challenge"),
      validUntilLedgerSeq: 1_000,
      networkPassphrase,
    });
    expect(passkeyChallenge(entry.preimageXdr)).toEqual(sha256(base64ToBytes(entry.preimageXdr)!));
  });

  it("is checked the way the contract checks it", () => {
    const challenge = new Uint8Array(32).fill(0xfb);
    const json = (type: string, value: string) =>
      new TextEncoder().encode(JSON.stringify({ type, challenge: value, origin: "https://example.org", crossOrigin: false }));
    expect(base64url(challenge)).toBe(`${"-_v7".repeat(10)}-_s`);
    expect(clientDataMatches(json("webauthn.get", base64url(challenge)), challenge)).toBe(true);
    expect(clientDataMatches(json("webauthn.create", base64url(challenge)), challenge)).toBe(false);
    expect(clientDataMatches(json("webauthn.get", base64url(new Uint8Array(32))), challenge)).toBe(false);
    expect(clientDataMatches(new TextEncoder().encode('{"type":"webauthn.get"}'), challenge)).toBe(false);
  });

  it("needs the user-present flag", () => {
    const data = new Uint8Array(37);
    expect(userWasPresent(data)).toBe(false);
    data[32] = 0x01;
    expect(userWasPresent(data)).toBe(true);
    expect(userWasPresent(data.subarray(0, 33))).toBe(false);
  });
});

describe.each<AuthEntryKind>(["v2", "legacy"])("a %s entry signed by a passkey", (kind) => {
  it("carries the assertion as the contract's Signature struct, and the expiry", async () => {
    const passkey = await createSoftwarePasskey();
    const unsigned = buildProveControlEntry({
      contractId: registryId,
      owner: wallet,
      nonce: sha256("a challenge"),
      validUntilLedgerSeq: 1_000,
      networkPassphrase,
      kind,
    });
    const assertion = await passkey.sign(passkeyChallenge(unsigned.preimageXdr));
    const signed = attachPasskeySignature({ entryXdr: unsigned.entryXdr, assertion, validUntilLedgerSeq: 1_000 });

    const credentials =
      signed.credentials.type === "sorobanCredentialsAddressV2"
        ? signed.credentials.addressV2
        : signed.credentials.type === "sorobanCredentialsAddress"
          ? signed.credentials.address
          : null;
    expect(signed.credentials.type).toBe(kind === "v2" ? "sorobanCredentialsAddressV2" : "sorobanCredentialsAddress");
    expect(credentials?.signatureExpirationLedger).toBe(1_000);
    const struct = scValToNative(credentials!.signature) as Record<string, Uint8Array>;
    expect(Object.keys(struct)).toEqual(["authenticator_data", "client_data_json", "signature"]);
    expect(new Uint8Array(struct.signature!)).toEqual(assertion.signature);
    expect(new Uint8Array(struct.client_data_json!)).toEqual(assertion.clientDataJson);
    // The invocation is untouched.
    const original = xdr.SorobanAuthorizationEntry.fromXdr(unsigned.entryXdr, "base64");
    expect(signed.rootInvocation.toXdr("base64")).toBe(original.rootInvocation.toXdr("base64"));
  });
});

describe("the struct", () => {
  it("is a map whose keys are sorted, as Soroban requires", () => {
    const value = passkeySignatureScVal({
      authenticatorData: new Uint8Array(37),
      clientDataJson: new Uint8Array(80),
      signature: new Uint8Array(64),
    });
    expect(value.type).toBe("scvMap");
    const keys = (value.type === "scvMap" ? value.map ?? [] : []).map((entry) => scValToNative(entry.key));
    expect(keys).toEqual([...keys].sort());
    expect(() =>
      passkeySignatureScVal({ authenticatorData: new Uint8Array(37), clientDataJson: new Uint8Array(80), signature: new Uint8Array(63) }),
    ).toThrow("64 bytes");
  });
});

describe("a software passkey", () => {
  it("answers as a browser and an authenticator do", async () => {
    const passkey = await createSoftwarePasskey();
    const challenge = sha256("an authorization payload");
    const assertion = await passkey.sign(challenge, "https://manifest.example");

    expect(isP256PublicKey(passkey.publicKey)).toBe(true);
    expect(clientDataMatches(assertion.clientDataJson, challenge)).toBe(true);
    expect(userWasPresent(assertion.authenticatorData)).toBe(true);
    expect(assertion.authenticatorData.subarray(0, 32)).toEqual(sha256("manifest.example"));
    expect(sValue(assertion.signature) <= N / 2n).toBe(true);

    const key = await webcrypto.subtle.importKey("raw", passkey.publicKey, { name: "ECDSA", namedCurve: "P-256" }, false, [
      "verify",
    ]);
    const clientDataHash = new Uint8Array(await webcrypto.subtle.digest("SHA-256", assertion.clientDataJson));
    const signed = Uint8Array.from([...assertion.authenticatorData, ...clientDataHash]);
    expect(await verifies(key, assertion.signature, signed)).toBe(true);
  });
});

describe("the wallet's address", () => {
  it("depends on the deployer, the key and the network, and nothing else", async () => {
    const deployer = Keypair.random().publicKey();
    const { raw } = await p256Keys();
    const { raw: other } = await p256Keys();
    const address = passkeyWalletAddress({ deployer, publicKey: raw, networkPassphrase });

    expect(StrKey.isValidContract(address)).toBe(true);
    expect(passkeyWalletAddress({ deployer, publicKey: raw, networkPassphrase })).toBe(address);
    expect(passkeyWalletAddress({ deployer, publicKey: other, networkPassphrase })).not.toBe(address);
    expect(passkeyWalletAddress({ deployer: Keypair.random().publicKey(), publicKey: raw, networkPassphrase })).not.toBe(address);
    expect(passkeyWalletAddress({ deployer, publicKey: raw, networkPassphrase: Networks.PUBLIC })).not.toBe(address);
  });
});
