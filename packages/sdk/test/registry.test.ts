import { describe, expect, it } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";
import { bytesToHex, RegistryClient, RegistryErrors, testnet } from "../src/index.ts";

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
