// The other exchanges, over the network: finding one (the registry, then its
// stellar.toml) and posting to its Travel Rule endpoint. Route tests replace
// this module with a stand-in.

import "server-only";
import { RegistryClient, discoverVasp, isTravelRuleEndpoint, type DiscoveredVasp } from "@manifest/sdk";
import type { ServerConfig } from "./config";

/** How long another exchange gets to answer a post. Its inbox checks the registry and our stellar.toml first. */
const POST_TIMEOUT_MS = 20_000;

/** Another exchange couldn't be reached, or refused what was sent; the message says which, in plain words. */
export class PeerError extends Error {
  readonly code: "unreachable" | "refused";
  constructor(code: PeerError["code"], message: string) {
    super(message);
    this.name = "PeerError";
    this.code = code;
  }
}

export interface Peers {
  /** Finds a registered exchange: throws DiscoveryError when it can't. */
  discover(vaspId: string): Promise<DiscoveredVasp>;
  /** Posts JSON to another exchange's Travel Rule endpoint and returns its JSON answer. Throws PeerError. */
  post(endpoint: string, body: unknown): Promise<unknown>;
}

export function getPeers(config: ServerConfig): Peers {
  const registry = new RegistryClient({
    contractId: config.registryId,
    networkPassphrase: config.networkPassphrase,
    rpcUrl: config.rpcUrl,
  });

  return {
    discover: (vaspId) => discoverVasp(registry, vaspId, { networkPassphrase: config.networkPassphrase }),

    async post(endpoint, body) {
      if (!isTravelRuleEndpoint(endpoint)) {
        throw new PeerError("unreachable", `${endpoint} isn't an https address, so nothing was sent to it.`);
      }
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(POST_TIMEOUT_MS),
        });
      } catch (error) {
        const reason = error instanceof Error && error.name === "TimeoutError" ? "it took too long to answer" : "the request failed";
        throw new PeerError("unreachable", `Couldn't reach ${endpoint}: ${reason}.`);
      }
      const answer: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        // The other exchange's own words, kept short: they're shown to the operator.
        const said = (answer as { error?: unknown } | null)?.error;
        const reason = typeof said === "string" && said.trim() ? said.trim().slice(0, 300) : `it answered ${response.status}`;
        throw new PeerError("refused", reason);
      }
      return answer;
    },
  };
}
