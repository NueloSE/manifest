import { describe, expect, it } from "vitest";
import { Address, Asset, Keypair, Networks, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  base64ToBytes,
  buildAuthEntryPreimage,
  bytesToBase64,
  signAuthEntryPreimage,
  verifyAuthEntrySignature,
  type AuthEntryKind,
} from "../src/index.ts";

const contractId = Asset.native().contractId(Networks.TESTNET);

function proveControlInvocation(owner: string): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(contractId).toScAddress(),
        functionName: "prove_control",
        args: [nativeToScVal(owner, { type: "address" }), nativeToScVal(new Uint8Array(32).fill(7))],
      }),
    ),
    subInvocations: [],
  });
}

function preimageFor(owner: string, kind: AuthEntryKind): string {
  return buildAuthEntryPreimage({
    address: owner,
    invocation: proveControlInvocation(owner),
    nonce: 42n,
    validUntilLedgerSeq: 1_000_000,
    networkPassphrase: Networks.TESTNET,
    kind,
  });
}

describe.each<AuthEntryKind>(["legacy", "v2"])("%s authorization preimage", (kind) => {
  const owner = Keypair.random();
  const preimageXdr = preimageFor(owner.publicKey(), kind);
  const signature = signAuthEntryPreimage(owner, preimageXdr);

  it("parses back to the expected envelope type", () => {
    const parsed = xdr.HashIdPreimage.fromXdr(base64ToBytes(preimageXdr)!);
    expect(parsed.type).toBe(
      kind === "v2" ? "envelopeTypeSorobanAuthorizationWithAddress" : "envelopeTypeSorobanAuthorization",
    );
  });

  it("accepts the owner's signature and reports the kind", () => {
    expect(verifyAuthEntrySignature({ address: owner.publicKey(), preimageXdr, signature })).toBe(kind);
  });

  it("rejects another account's signature", () => {
    const other = Keypair.random();
    const forged = signAuthEntryPreimage(other, preimageXdr);
    expect(verifyAuthEntrySignature({ address: owner.publicKey(), preimageXdr, signature: forged })).toBeNull();
    expect(verifyAuthEntrySignature({ address: other.publicKey(), preimageXdr, signature })).toBeNull();
  });

  it("rejects a preimage changed after signing", () => {
    const bytes = base64ToBytes(preimageXdr)!;
    const last = bytes.length - 1;
    bytes[last] = bytes[last]! ^ 1;
    expect(
      verifyAuthEntrySignature({ address: owner.publicKey(), preimageXdr: bytesToBase64(bytes), signature }),
    ).toBeNull();
  });

  it("rejects garbage input without throwing", () => {
    expect(verifyAuthEntrySignature({ address: owner.publicKey(), preimageXdr: "AAAA", signature })).toBeNull();
    expect(verifyAuthEntrySignature({ address: "GBAD", preimageXdr, signature })).toBeNull();
    expect(verifyAuthEntrySignature({ address: owner.publicKey(), preimageXdr, signature: "xyz" })).toBeNull();
  });
});

describe("which address a preimage binds", () => {
  it("v2: rejects a valid signature when the preimage names a different account", () => {
    const signer = Keypair.random();
    const victim = Keypair.random();
    const preimageXdr = preimageFor(victim.publicKey(), "v2");
    const signature = signAuthEntryPreimage(signer, preimageXdr);
    expect(verifyAuthEntrySignature({ address: signer.publicKey(), preimageXdr, signature })).toBeNull();
  });

  it("legacy: does not bind the address, so callers must check the address they issued it to", () => {
    // The classic payload holds no signer address: any key's signature over it
    // verifies for that key. Verify against the address the challenge was for.
    const signer = Keypair.random();
    const victim = Keypair.random();
    const preimageXdr = preimageFor(victim.publicKey(), "legacy");
    const signature = signAuthEntryPreimage(signer, preimageXdr);
    expect(verifyAuthEntrySignature({ address: signer.publicKey(), preimageXdr, signature })).toBe("legacy");
    expect(verifyAuthEntrySignature({ address: victim.publicKey(), preimageXdr, signature })).toBeNull();
  });
});
