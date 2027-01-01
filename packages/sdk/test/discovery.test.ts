import { describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { Err, Ok } from "@stellar/stellar-sdk/contract";
import {
  boxKeyPair,
  DiscoveryError,
  discoverVasp,
  discoverVaspOf,
  fetchStellarToml,
  getTransfer,
  getVasp,
  isTravelRuleEndpoint,
  MAX_TOML_BYTES,
  readTravelRuleToml,
  RegistryClient,
  stellarTomlUrl,
  testnet,
  travelRuleToml,
} from "../src/index.ts";

const PASSPHRASE = "Test SDF Network ; September 2015";
const EXCHANGE_B_ACCOUNT = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 11)).publicKey();
const exchangeB = boxKeyPair(new Uint8Array(32).fill(2));

const exchangeBToml = travelRuleToml({
  networkPassphrase: PASSPHRASE,
  accounts: [EXCHANGE_B_ACCOUNT],
  endpoint: "http://localhost:3000/api/vasps/exchange_b/inbox",
  encryptionKey: exchangeB.publicKey,
  orgName: "Exchange B Demo Ltda.",
  orgUrl: "http://localhost:3000/exchange-b",
});

async function discoveryError(run: () => Promise<unknown>): Promise<DiscoveryError> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(DiscoveryError);
    return error as DiscoveryError;
  }
  throw new Error("expected a DiscoveryError");
}

/** A fetch that serves one body for every URL and records what it was asked. */
function serving(body: string, init: ResponseInit = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fake = (async (url: string | URL | Request, requestInit?: RequestInit) => {
    calls.push({ url: String(url), init: requestInit });
    return new Response(body, init);
  }) as typeof fetch;
  return { fetch: fake, calls };
}

// The real client's spec, so the stand-in below names errors as the contract does.
const { spec } = new RegistryClient({
  contractId: testnet.registry.contractId,
  networkPassphrase: testnet.networkPassphrase,
  rpcUrl: testnet.rpcUrl,
});

/**
 * A registry that knows exchange_b, as a stand-in for the generated client. Like
 * the real one, it reports a contract error by the contract's description of it.
 */
function registryStub(vasp = { active: true, admin: EXCHANGE_B_ACCOUNT, home_domain: "localhost:3000/exchange-b" }) {
  return {
    spec,
    get_vasp: async ({ id }: { id: string }) => {
      if (id === "exchange_b") return { result: new Ok(vasp) };
      if (id === "exchange_s") return { result: new Err({ message: "The exchange is suspended." }) };
      return { result: new Err({ message: "No exchange is registered under this ID." }) };
    },
    vasp_of: async ({ account }: { account: string }) => ({
      result: account === EXCHANGE_B_ACCOUNT ? "exchange_b" : undefined,
    }),
    get_transfer: async ({ transfer_id }: { transfer_id: bigint }) => {
      if (transfer_id === 1n) throw new Error("HostError: Error(Contract, #1)\nEvent log: ...");
      if (transfer_id === 2n) throw new Error("HostError: Error(Storage, MissingValue)");
      if (transfer_id === 4n) return { result: new Err({ message: "NotFound" }) };
      return { result: new Err({ message: "No transfer is committed under this ID." }) };
    },
  } as unknown as RegistryClient;
}

describe("stellarTomlUrl", () => {
  it("follows SEP-1 for a bare domain", () => {
    expect(stellarTomlUrl("exchange.example")).toBe("https://exchange.example/.well-known/stellar.toml");
    expect(stellarTomlUrl("Exchange.Example")).toBe("https://exchange.example/.well-known/stellar.toml");
  });

  it("accepts a port and a path, and uses http only on loopback hosts", () => {
    expect(stellarTomlUrl("localhost:3000/exchange-b")).toBe("http://localhost:3000/exchange-b/.well-known/stellar.toml");
    expect(stellarTomlUrl("127.0.0.1:3100/exchange-a/")).toBe("http://127.0.0.1:3100/exchange-a/.well-known/stellar.toml");
    expect(stellarTomlUrl("demo.example:8443/exchange-b")).toBe("https://demo.example:8443/exchange-b/.well-known/stellar.toml");
  });

  it("refuses anything that isn't a home domain", () => {
    for (const bad of [
      "https://exchange.example",
      "user@exchange.example",
      "exchange example",
      "exchange.example/../admin",
      "exchange.example?x=1",
      "localhost:99999",
      "-bad.example",
      "",
    ]) {
      expect(() => stellarTomlUrl(bad), bad).toThrow(DiscoveryError);
    }
  });
});

describe("isTravelRuleEndpoint", () => {
  it("takes https anywhere and http only on loopback, never with credentials", () => {
    expect(isTravelRuleEndpoint("https://exchange.example/api/vasps/exchange_b/inbox")).toBe(true);
    expect(isTravelRuleEndpoint("http://localhost:3000/api/vasps/exchange_b/inbox")).toBe(true);
    expect(isTravelRuleEndpoint("http://[::1]:3000/inbox")).toBe(true);
    expect(isTravelRuleEndpoint("http://exchange.example/inbox")).toBe(false);
    expect(isTravelRuleEndpoint("https://user:pass@exchange.example/inbox")).toBe(false);
    expect(isTravelRuleEndpoint("ftp://exchange.example/inbox")).toBe(false);
    expect(isTravelRuleEndpoint("not a url")).toBe(false);
  });
});

describe("travelRuleToml and readTravelRuleToml", () => {
  it("round-trip the Travel Rule fields and the organization's name", () => {
    expect(exchangeBToml).toContain('TRAVEL_RULE_ENDPOINT = "http://localhost:3000/api/vasps/exchange_b/inbox"');
    expect(exchangeBToml).toContain("[DOCUMENTATION]");
    const read = readTravelRuleToml(exchangeBToml);
    expect(read).toEqual({
      endpoint: "http://localhost:3000/api/vasps/exchange_b/inbox",
      encryptionKey: exchangeB.publicKey,
      orgName: "Exchange B Demo Ltda.",
      networkPassphrase: PASSPHRASE,
      accounts: [EXCHANGE_B_ACCOUNT],
    });
  });

  it("refuses a toml without usable Travel Rule fields", () => {
    const key = 'TRAVEL_RULE_ENCRYPTION_KEY = "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI="';
    const cases: [string, RegExp][] = [
      ["this is = not [toml", /isn't valid TOML/],
      [key, /no TRAVEL_RULE_ENDPOINT/],
      [`TRAVEL_RULE_ENDPOINT = "http://exchange.example/inbox"\n${key}`, /https URL/],
      ['TRAVEL_RULE_ENDPOINT = "https://exchange.example/inbox"', /no TRAVEL_RULE_ENCRYPTION_KEY/],
      ['TRAVEL_RULE_ENDPOINT = "https://exchange.example/inbox"\nTRAVEL_RULE_ENCRYPTION_KEY = "AAAA"', /32 bytes/],
    ];
    for (const [text, message] of cases) {
      expect(() => readTravelRuleToml(text), text).toThrow(message);
    }
  });
});

describe("fetchStellarToml", () => {
  it("fetches the toml without following redirects", async () => {
    const server = serving(exchangeBToml);
    const { url, text } = await fetchStellarToml("localhost:3000/exchange-b", { fetch: server.fetch });
    expect(url).toBe("http://localhost:3000/exchange-b/.well-known/stellar.toml");
    expect(text).toBe(exchangeBToml);
    expect(server.calls[0]?.init?.redirect).toBe("error");
  });

  it("says when the toml can't be fetched", async () => {
    const missing = await discoveryError(() =>
      fetchStellarToml("exchange.example", { fetch: serving("", { status: 404 }).fetch }),
    );
    expect(missing.code).toBe("toml_unreachable");
    expect(missing.message).toMatch(/answered 404/);

    const slow = (async () => {
      throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    }) as typeof fetch;
    const timedOut = await discoveryError(() => fetchStellarToml("exchange.example", { fetch: slow }));
    expect(timedOut.message).toMatch(/took too long/);
  });

  it("stops reading past 100 KB", async () => {
    const big = "#".repeat(MAX_TOML_BYTES + 1);
    const error = await discoveryError(() => fetchStellarToml("exchange.example", { fetch: serving(big).fetch }));
    expect(error.code).toBe("toml_invalid");
    expect(error.message).toMatch(/over 100 KB/);
  });
});

describe("discoverVasp", () => {
  it("goes from the registry to the toml's endpoint and key", async () => {
    const server = serving(exchangeBToml);
    const found = await discoverVasp(registryStub(), "exchange_b", { fetch: server.fetch, networkPassphrase: PASSPHRASE });
    expect(found).toMatchObject({
      id: "exchange_b",
      admin: EXCHANGE_B_ACCOUNT,
      homeDomain: "localhost:3000/exchange-b",
      tomlUrl: "http://localhost:3000/exchange-b/.well-known/stellar.toml",
      endpoint: "http://localhost:3000/api/vasps/exchange_b/inbox",
      orgName: "Exchange B Demo Ltda.",
    });
    expect(found.encryptionKey).toEqual(exchangeB.publicKey);
  });

  it("starts from an account, and gives null for a self-hosted wallet", async () => {
    const { fetch } = serving(exchangeBToml);
    expect((await discoverVaspOf(registryStub(), EXCHANGE_B_ACCOUNT, { fetch }))?.id).toBe("exchange_b");
    expect(await discoverVaspOf(registryStub(), Keypair.fromRawEd25519Seed(Buffer.alloc(32, 13)).publicKey(), { fetch })).toBeNull();
  });

  it("refuses an unknown or suspended exchange, and a toml for another network", async () => {
    const { fetch } = serving(exchangeBToml);
    expect((await discoveryError(() => discoverVasp(registryStub(), "exchange_z", { fetch }))).code).toBe("not_registered");
    const suspended = registryStub({ active: false, admin: EXCHANGE_B_ACCOUNT, home_domain: "localhost:3000/exchange-b" });
    expect((await discoveryError(() => discoverVasp(suspended, "exchange_b", { fetch }))).code).toBe("inactive");
    const mainnet = await discoveryError(() =>
      discoverVasp(registryStub(), "exchange_b", { fetch, networkPassphrase: "Public Global Stellar Network ; September 2015" }),
    );
    expect(mainnet.code).toBe("wrong_network");
  });
});

describe("registry reads", () => {
  it("give null for an unknown exchange or transfer, however the contract says so", async () => {
    const registry = registryStub();
    expect(await getVasp(registry, "exchange_z")).toBeNull();
    expect(await getTransfer(registry, 1n)).toBeNull(); // Error(Contract, #1) from the simulation
    expect(await getTransfer(registry, "3")).toBeNull(); // NotFound as a result, by its description
    expect(await getTransfer(registry, 4n)).toBeNull(); // NotFound as a result, by its name
    await expect(getTransfer(registry, 2n)).rejects.toThrow(/MissingValue/);
    await expect(getVasp(registry, "exchange_s")).rejects.toThrow(/suspended/); // another error isn't "none"
  });
});
