import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { signAuthEntryPreimage, signSep53Message } from "@manifest/sdk";
import { POST as buildAuthEntry } from "@/app/api/wallet-check/auth-entry/route";
import { POST as verify } from "@/app/api/wallet-check/verify/route";

function post(body: unknown): Request {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

afterEach(() => vi.restoreAllMocks());

describe("POST /api/wallet-check/verify (message)", () => {
  const signer = Keypair.random();
  const message = "Manifest wallet test";
  const signature = signSep53Message(signer, message);

  it("accepts a valid SEP-53 signature and reports base64", async () => {
    const res = await verify(post({ type: "message", address: signer.publicKey(), message, signature }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ valid: true, signatureEncoding: "base64" });
  });

  it("returns valid: false for a different message", async () => {
    const res = await verify(post({ type: "message", address: signer.publicKey(), message: "other", signature }));
    expect(await res.json()).toMatchObject({ valid: false });
  });

  it("rejects malformed requests with 400", async () => {
    expect((await verify(post("not json"))).status).toBe(400);
    expect((await verify(post({ type: "nope", address: "G", signature: "x" }))).status).toBe(400);
    expect((await verify(post({ type: "message", address: signer.publicKey(), signature }))).status).toBe(400);
  });
});

describe("auth entry round trip: build, sign as a wallet would, verify", () => {
  for (const kind of ["legacy", "v2"] as const) {
    it(`verifies a ${kind} preimage signed by the account`, async () => {
      // The route reads only `sequence`, so the stub skips the XDR fields.
      const latest = { id: "test", sequence: 1_000, protocolVersion: "30", closeTime: "0" };
      vi.spyOn(rpc.Server.prototype, "getLatestLedger").mockResolvedValue(
        latest as unknown as Awaited<ReturnType<rpc.Server["getLatestLedger"]>>,
      );
      const owner = Keypair.random();

      const built = await buildAuthEntry(post({ address: owner.publicKey(), kind }));
      expect(built.status).toBe(200);
      const { preimageXdr, validUntilLedgerSeq } = await built.json();
      expect(validUntilLedgerSeq).toBe(1_100);

      const signature = signAuthEntryPreimage(owner, preimageXdr);
      const res = await verify(post({ type: "authEntry", address: owner.publicKey(), preimageXdr, signature }));
      expect(await res.json()).toEqual({ valid: true, kind, signatureEncoding: "base64" });

      // Someone else's signature never passes for the owner's address.
      const intruder = Keypair.random();
      const forged = signAuthEntryPreimage(intruder, preimageXdr);
      const wrong = await verify(post({ type: "authEntry", address: owner.publicKey(), preimageXdr, signature: forged }));
      expect(await wrong.json()).toMatchObject({ valid: false });
    });
  }

  it("rejects a bad address or kind before calling Stellar", async () => {
    const spy = vi.spyOn(rpc.Server.prototype, "getLatestLedger");
    expect((await buildAuthEntry(post({ address: "GBAD", kind: "v2" }))).status).toBe(400);
    expect((await buildAuthEntry(post({ address: Keypair.random().publicKey(), kind: "v3" }))).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  it("answers 502 when Stellar RPC is unreachable", async () => {
    vi.spyOn(rpc.Server.prototype, "getLatestLedger").mockRejectedValue(new Error("offline"));
    const res = await buildAuthEntry(post({ address: Keypair.random().publicKey(), kind: "legacy" }));
    expect(res.status).toBe(502);
  });
});
