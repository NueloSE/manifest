// The registry page's reads (lib/server/registry), against a registry in memory.

import { Asset, Keypair, Networks, StrKey } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newBoxSecretKey, testnet, type Vasp } from "@manifest/sdk";
import type { Chain } from "@/lib/server/chain";
import { serverConfig } from "@/lib/server/config";
import { loadRegistry, lookUpAddress } from "@/lib/server/registry";

const registryId = Asset.native().contractId(Networks.TESTNET);
const admin = Keypair.random().publicKey();
const exchangeA = Keypair.random();
const exchangeB = Keypair.random();
const config = serverConfig({
  MANIFEST_REGISTRY_CONTRACT_ID: registryId,
  EXCHANGE_A_SECRET_KEY: exchangeA.secret(),
  EXCHANGE_B_SECRET_KEY: exchangeB.secret(),
  EXCHANGE_A_BOX_SECRET_KEY: newBoxSecretKey(),
  EXCHANGE_B_BOX_SECRET_KEY: newBoxSecretKey(),
  DEMOEUR_ISSUER: Keypair.random().publicKey(),
});

let vasps: Map<string, Vasp>;
let links: Map<string, string>;
let wasmHash: string | null;

const chain = {
  registryInfo: vi.fn(async () => ({ admin, wasmHash })),
  getVasp: vi.fn(async (id: string) => vasps.get(id) ?? null),
  vaspOf: vi.fn(async (account: string) => links.get(account) ?? null),
} as unknown as Chain;

beforeEach(() => {
  vi.clearAllMocks();
  vasps = new Map([
    ["exchange_a", { admin: exchangeA.publicKey(), home_domain: "localhost:3000/exchange-a", active: true }],
    ["exchange_b", { admin: exchangeB.publicKey(), home_domain: "manifest.example/exchange-b", active: true }],
  ]);
  links = new Map([
    [exchangeA.publicKey(), "exchange_a"],
    [exchangeB.publicKey(), "exchange_b"],
  ]);
  wasmHash = testnet.registry.wasmHash;
});

describe("loadRegistry", () => {
  it("reads the contract, the code it runs and both exchanges", async () => {
    const view = await loadRegistry({ config, chain });
    expect(view).toMatchObject({ contractId: registryId, admin, wasmHash: testnet.registry.wasmHash });
    expect(view.attestedHash).toBe(testnet.registry.wasmHash);
    expect(view.exchanges).toEqual([
      {
        id: "exchange_a",
        name: "Exchange A",
        account: exchangeA.publicKey(),
        vasp: vasps.get("exchange_a"),
        tomlUrl: "http://localhost:3000/exchange-a/.well-known/stellar.toml",
        linkedTo: "exchange_a",
      },
      {
        id: "exchange_b",
        name: "Exchange B",
        account: exchangeB.publicKey(),
        vasp: vasps.get("exchange_b"),
        tomlUrl: "https://manifest.example/exchange-b/.well-known/stellar.toml",
        linkedTo: "exchange_b",
      },
    ]);
  });

  it("reports code that isn't CI's build, a missing exchange and an account linked elsewhere", async () => {
    wasmHash = "ab".repeat(32);
    vasps.delete("exchange_b");
    links.set(exchangeA.publicKey(), "someone_else");
    const view = await loadRegistry({ config, chain });
    expect(view.wasmHash).not.toBe(view.attestedHash);
    expect(view.exchanges[0]).toMatchObject({ linkedTo: "someone_else" });
    expect(view.exchanges[1]).toMatchObject({ vasp: null, tomlUrl: null, linkedTo: "exchange_b" });
  });

  it("gives no stellar.toml link for a home domain that doesn't name one", async () => {
    vasps.set("exchange_a", { ...vasps.get("exchange_a")!, home_domain: "https://not a domain" });
    const view = await loadRegistry({ config, chain });
    expect(view.exchanges[0]!.tomlUrl).toBeNull();
  });
});

describe("lookUpAddress", () => {
  it("names the exchange that linked an account, with its home domain", async () => {
    const answer = await lookUpAddress(chain, ` ${exchangeB.publicKey()} `);
    expect(answer).toEqual({
      kind: "exchange",
      address: exchangeB.publicKey(),
      id: "exchange_b",
      vasp: vasps.get("exchange_b"),
      tomlUrl: "https://manifest.example/exchange-b/.well-known/stellar.toml",
    });
  });

  it("answers for a self-hosted wallet without asking about an exchange", async () => {
    const wallet = Keypair.random().publicKey();
    expect(await lookUpAddress(chain, wallet)).toEqual({ kind: "unlinked", address: wallet });
    expect(chain.getVasp).not.toHaveBeenCalled();
  });

  it("takes contract addresses and lower-case input", async () => {
    const contract = StrKey.encodeContract(Buffer.alloc(32, 7));
    links.set(contract, "exchange_a");
    expect(await lookUpAddress(chain, contract.toLowerCase())).toMatchObject({ kind: "exchange", address: contract });
    expect(chain.vaspOf).toHaveBeenCalledWith(contract);
  });

  it("refuses what isn't an address, without asking Stellar", async () => {
    for (const input of ["GABC", "", `${exchangeA.publicKey()}X`, exchangeA.publicKey().replace("G", "M")]) {
      expect(await lookUpAddress(chain, input)).toEqual({ kind: "invalid", input });
    }
    expect(chain.vaspOf).not.toHaveBeenCalled();
  });

  it("recognises a secret key pasted by mistake, and doesn't repeat it", async () => {
    const answer = await lookUpAddress(chain, ` ${exchangeA.secret().toLowerCase()} `);
    expect(answer).toEqual({ kind: "secret" });
    expect(JSON.stringify(answer)).not.toContain(exchangeA.secret().slice(1, 12));
    expect(chain.vaspOf).not.toHaveBeenCalled();
  });

  it("lets Stellar's errors through, for the page to show", async () => {
    vi.mocked(chain.vaspOf).mockRejectedValueOnce(new Error("RPC timed out"));
    await expect(lookUpAddress(chain, exchangeA.publicKey())).rejects.toThrow("RPC timed out");
  });
});
