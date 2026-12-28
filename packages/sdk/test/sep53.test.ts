import { describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { base64ToBytes, bytesToHex, signSep53Message, verifySep53Message } from "../src/index.ts";

// Test vectors published in SEP-53 itself ("Test cases"). The key is the spec's
// public example key: it is printed in the standard and holds nothing.
// https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md
const SPEC_KEY = "SAKICEVQLYWGSOJS4WW7HZJWAHZVEEBS527LHK5V4MLJALYKICQCJXMW"; // gitleaks:allow
const SPEC_ADDRESS = "GBXFXNDLV4LSWA4VB7YIL5GBD7BVNR22SGBTDKMO2SBZZHDXSKZYCP7L";

const vectors: { name: string; message: string | Uint8Array; base64: string; hex: string }[] = [
  {
    name: "ASCII message",
    message: "Hello, World!",
    base64: "fO5dbYhXUhBMhe6kId/cuVq/AfEnHRHEvsP8vXh03M1uLpi5e46yO2Q8rEBzu3feXQewcQE5GArp88u6ePK6BA==",
    hex: "7cee5d6d885752104c85eea421dfdcb95abf01f1271d11c4bec3fcbd7874dccd6e2e98b97b8eb23b643cac4073bb77de5d07b0710139180ae9f3cbba78f2ba04",
  },
  {
    name: "Japanese message",
    message: "こんにちは、世界！",
    base64: "CDU265Xs8y3OWbB/56H9jPgUss5G9A0qFuTqH2zs2YDgTm+++dIfmAEceFqB7bhfN3am59lCtDXrCtwH2k1GBA==",
    hex: "083536eb95ecf32dce59b07fe7a1fd8cf814b2ce46f40d2a16e4ea1f6cecd980e04e6fbef9d21f98011c785a81edb85f3776a6e7d942b435eb0adc07da4d4604",
  },
  {
    name: "binary message",
    message: base64ToBytes("2zZDP1sa1BVBfLP7TeeMk3sUbaxAkUhBhDiNdrksaFo=")!,
    base64: "VA1+7hefNwv2NKScH6n+Sljj15kLAge+M2wE7fzFOf+L0MMbssA1mwfJZRyyrhBORQRle10X1Dxpx+UOI4EbDQ==",
    hex: "540d7eee179f370bf634a49c1fa9fe4a58e3d7990b0207be336c04edfcc539ff8bd0c31bb2c0359b07c9651cb2ae104e4504657b5d17d43c69c7e50e23811b0d",
  },
];

describe("SEP-53 spec vectors", () => {
  const keypair = Keypair.fromSecret(SPEC_KEY);

  it("derives the spec's address from the spec's key", () => {
    expect(keypair.publicKey()).toBe(SPEC_ADDRESS);
  });

  for (const v of vectors) {
    it(`signs the ${v.name} exactly as the spec does`, () => {
      const signature = signSep53Message(keypair, v.message);
      expect(signature).toBe(v.base64);
      expect(bytesToHex(base64ToBytes(signature)!)).toBe(v.hex);
    });

    it(`verifies the ${v.name} signature in base64 and in hex`, () => {
      expect(verifySep53Message({ address: SPEC_ADDRESS, message: v.message, signature: v.base64 })).toBe(true);
      expect(verifySep53Message({ address: SPEC_ADDRESS, message: v.message, signature: v.hex })).toBe(true);
    });
  }
});

describe("verifySep53Message rejects", () => {
  const signer = Keypair.random();
  const message = "Manifest: prove you control this wallet";
  const signature = signSep53Message(signer, message);

  it("accepts the untouched message", () => {
    expect(verifySep53Message({ address: signer.publicKey(), message, signature })).toBe(true);
  });

  it("a changed message", () => {
    expect(verifySep53Message({ address: signer.publicKey(), message: message + ".", signature })).toBe(false);
  });

  it("another account's address", () => {
    expect(verifySep53Message({ address: Keypair.random().publicKey(), message, signature })).toBe(false);
  });

  it("a malformed address or signature, without throwing", () => {
    expect(verifySep53Message({ address: "GNOTANADDRESS", message, signature })).toBe(false);
    expect(verifySep53Message({ address: signer.publicKey(), message, signature: "not base64!" })).toBe(false);
    expect(verifySep53Message({ address: signer.publicKey(), message, signature: "AAAA" })).toBe(false);
  });

  it("a plain ed25519 signature over the raw message (no SEP-53 prefix)", () => {
    const raw = btoa(String.fromCharCode(...signer.sign(new TextEncoder().encode(message))));
    expect(verifySep53Message({ address: signer.publicKey(), message, signature: raw })).toBe(false);
  });
});
