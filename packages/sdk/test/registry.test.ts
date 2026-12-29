import { afterEach, describe, expect, it, vi } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";
import {
  bytesToHex,
  challengeNonce,
  getVasp,
  hasOnchainProof,
  RegistryClient,
  RegistryErrors,
  RpcBusyError,
  SEND_ATTEMPTS,
  testnet,
  vaspOf,
  type OwnershipChallenge,
} from "../src/index.ts";

// Building the client needs no network, and nothing here calls one.
const client = new RegistryClient({
  contractId: testnet.registry.contractId,
  networkPassphrase: testnet.networkPassphrase,
  rpcUrl: testnet.rpcUrl,
});

// The control_proved event from the first proof on the testnet registry
// (transaction 45703cc2…, ledger 6496174), exactly as RPC getEvents returned it.
const provedOnTestnet = {
  topics: [
    "AAAADwAAAA5jb250cm9sX3Byb3ZlZAAA",
    "AAAAEgAAAAAAAAAAM3/Kk1IC01bH8UWX9Ku0scmYVy1WX2v57AAlEKcivaE=",
  ],
  data: "AAAAEQAAAAEAAAABAAAADwAAAAVub25jZQAAAAAAAA0AAAAgGx1mcWCLrcWEWjE389kStOEP4A0MJITtyumjPDgvsAk=",
  owner: "GAZX7SUTKIBNGVWH6FCZP5FLWSY4TGCXFVLF627Z5QACKEFHEK62D53L",
  nonce: "1b1d6671608badc5845a3137f3d912b4e10fe00d0c2484edcae9a33c382fb009",
};

describe("registry client", () => {
  it("has a method for every contract function", () => {
    const functions = [
      "admin",
      "register_vasp",
      "set_vasp_active",
      "get_vasp",
      "add_account",
      "vasp_of",
      "prove_control",
      "has_proof",
      "commit",
      "decide",
      "get_transfer",
      "is_cleared",
    ] as const;
    for (const name of functions) expect(typeof client[name], name).toBe("function");
  });

  it("encodes commit's arguments with the contract's types", () => {
    const args = client.spec.funcArgsToScVals("commit", {
      transfer_id: 7_314_912_005_118_437n,
      from_vasp: "exchange_a",
      to_vasp: "exchange_b",
      payload_hash: new Uint8Array(32).fill(9),
    });
    expect(args.map((arg) => arg.type)).toEqual(["scvU64", "scvSymbol", "scvSymbol", "scvBytes"]);
  });

  it("decodes a real control_proved event from testnet", () => {
    const event = client.parseEvent(provedOnTestnet.topics, provedOnTestnet.data);
    expect(event?.name).toBe("ControlProved");
    if (event?.name !== "ControlProved") return;
    expect(event.data.owner).toBe(provedOnTestnet.owner);
    expect(event.data.nonce && bytesToHex(event.data.nonce)).toBe(provedOnTestnet.nonce);
  });

  it("builds an event filter that matches that event's topics", () => {
    expect(client.controlProvedEventFilter({ owner: provedOnTestnet.owner })).toEqual(
      provedOnTestnet.topics,
    );
  });

  it("names the contract's errors", () => {
    expect(RegistryErrors[2].message).toBe("AlreadyExists");
    expect(RegistryErrors[6].message).toBe("VaspInactive");
  });
});

describe("testnet deployment", () => {
  it("records a contract ID and a wasm hash", () => {
    expect(StrKey.isValidContract(testnet.registry.contractId)).toBe(true);
    expect(testnet.registry.wasmHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("registry reads", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // A stand-in client: these helpers only call two read methods. The first
  // `busy` calls fail as testnet's RPC does when it's overloaded.
  function fakeRegistry(answers: { vaspOf?: string | null; hasProof?: boolean; busy?: number }) {
    const calls: { method: string; args: Record<string, unknown> }[] = [];
    const registry = {
      vasp_of: async (args: Record<string, unknown>) => {
        calls.push({ method: "vasp_of", args });
        if (calls.length <= (answers.busy ?? 0)) throw { code: -32004, message: "preflight queue full; retry later" };
        return { result: answers.vaspOf ?? undefined };
      },
      has_proof: async (args: Record<string, unknown>) => {
        calls.push({ method: "has_proof", args });
        return { result: answers.hasProof ?? false };
      },
    } as unknown as RegistryClient;
    return { registry, calls };
  }

  it("treats an account no exchange has linked as self-hosted", async () => {
    expect(await vaspOf(fakeRegistry({ vaspOf: "exchange_b" }).registry, provedOnTestnet.owner)).toBe("exchange_b");
    expect(await vaspOf(fakeRegistry({}).registry, provedOnTestnet.owner)).toBeNull();
  });

  it("checks an on-chain proof from the challenge alone", async () => {
    const challenge: OwnershipChallenge = {
      exchange: "exchange_a",
      transfer_id: "7",
      owner: provedOnTestnet.owner,
      amount: "1500.00",
      asset: "EUR",
      expires_at: 1_798_761_600,
    };
    const { registry, calls } = fakeRegistry({ hasProof: true });
    expect(await hasOnchainProof(registry, challenge)).toBe(true);
    expect(calls).toEqual([
      { method: "has_proof", args: { owner: challenge.owner, nonce: challengeNonce(challenge) } },
    ]);
  });

  it("asks again while the RPC is busy, as testnet's is under load", async () => {
    vi.useFakeTimers();
    const { registry, calls } = fakeRegistry({ vaspOf: "exchange_b", busy: 2 });
    const answer = vaspOf(registry, provedOnTestnet.owner);
    await vi.runAllTimersAsync();
    expect(await answer).toBe("exchange_b");
    expect(calls).toHaveLength(3);
  });

  it(`gives up with RpcBusyError after ${SEND_ATTEMPTS} busy answers`, async () => {
    vi.useFakeTimers();
    const { registry, calls } = fakeRegistry({ busy: Infinity });
    const answer = vaspOf(registry, provedOnTestnet.owner);
    const settled = expect(answer).rejects.toBeInstanceOf(RpcBusyError);
    await vi.runAllTimersAsync();
    await settled;
    expect(calls).toHaveLength(SEND_ATTEMPTS);
  });

  it("doesn't take a busy RPC for an unknown exchange", async () => {
    vi.useFakeTimers();
    const registry = {
      get_vasp: async () => {
        throw { code: -32004, message: "preflight queue full; retry later" };
      },
    } as unknown as RegistryClient;
    const answer = getVasp(registry, "exchange_b");
    const settled = expect(answer).rejects.toBeInstanceOf(RpcBusyError);
    await vi.runAllTimersAsync();
    await settled;
  });
});
