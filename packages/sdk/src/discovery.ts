// Finding another exchange: its entry in the registry, then its stellar.toml
// (SEP-1), where Manifest proposes two fields:
//
//   TRAVEL_RULE_ENDPOINT        where to post Travel Rule envelopes
//   TRAVEL_RULE_ENCRYPTION_KEY  the X25519 public key to seal them to (base64)

import { parse, stringify } from "smol-toml";
import { base64ToBytes, bytesToBase64 } from "./encoding.ts";
import type { Client as RegistryClient } from "./generated/registry/index.ts";
import { getVasp, vaspOf } from "./registry.ts";

/** SEP-1 asks for a stellar.toml under 100 KB. */
export const MAX_TOML_BYTES = 100 * 1024;
const DEFAULT_TIMEOUT_MS = 5_000;

export type DiscoveryErrorCode =
  | "not_registered"
  | "inactive"
  | "bad_home_domain"
  | "toml_unreachable"
  | "toml_invalid"
  | "wrong_network";

/** Another exchange can't be found or reached; the message says why in plain words. */
export class DiscoveryError extends Error {
  readonly code: DiscoveryErrorCode;
  constructor(code: DiscoveryErrorCode, message: string) {
    super(message);
    this.name = "DiscoveryError";
    this.code = code;
  }
}

export interface TravelRuleToml {
  endpoint: string;
  encryptionKey: Uint8Array;
  /** DOCUMENTATION.ORG_NAME: the exchange's legal name, as it states it. */
  orgName: string | null;
  networkPassphrase: string | null;
  accounts: string[];
}

export interface DiscoveredVasp extends TravelRuleToml {
  id: string;
  /** The exchange's admin account in the registry. */
  admin: string;
  homeDomain: string;
  tomlUrl: string;
}

export interface FetchOptions {
  /** Defaults to the global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** localhost, 127.x.x.x and [::1]: the only hosts reached over plain http. */
export function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "[::1]" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/**
 * The URL of a home domain's stellar.toml. SEP-1 puts it at
 * https://DOMAIN/.well-known/stellar.toml. Manifest also accepts a port and a
 * path after the domain (localhost:3000/exchange-b), because its demo serves
 * both exchanges from one site, and uses plain http for loopback hosts only.
 */
export function stellarTomlUrl(homeDomain: string): string {
  const label = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
  const pattern = new RegExp(`^(${label}(?:\\.${label})*|\\[::1\\])(?::(\\d{1,5}))?((?:/[a-z0-9._~-]+)*)/?$`, "i");
  const match = pattern.exec(homeDomain.trim());
  const port = match?.[2];
  const dotSegment = (match?.[3] ?? "").split("/").some((segment) => /^\.+$/.test(segment));
  if (!match || dotSegment || (port !== undefined && (Number(port) < 1 || Number(port) > 65_535))) {
    throw new DiscoveryError(
      "bad_home_domain",
      `"${homeDomain}" isn't a home domain such as exchange.example or localhost:3000/exchange-b.`,
    );
  }
  const host = match[1]!.toLowerCase();
  const scheme = isLoopbackHost(host) ? "http" : "https";
  return `${scheme}://${host}${port ? `:${port}` : ""}${match[3] ?? ""}/.well-known/stellar.toml`;
}

/** Fetches a home domain's stellar.toml: no redirects, a time limit, and at most 100 KB. */
export async function fetchStellarToml(
  homeDomain: string,
  options: FetchOptions = {},
): Promise<{ url: string; text: string }> {
  const url = stellarTomlUrl(homeDomain);
  const doFetch = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      headers: { accept: "text/plain, application/toml, */*" },
    });
  } catch (error) {
    const reason = error instanceof Error && error.name === "TimeoutError" ? "it took too long" : "the request failed";
    throw new DiscoveryError("toml_unreachable", `Couldn't fetch ${url}: ${reason}.`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new DiscoveryError("toml_unreachable", `Couldn't fetch ${url}: it answered ${response.status}.`);
  }
  return { url, text: await readLimited(response, url) };
}

async function readLimited(response: Response, url: string): Promise<string> {
  const tooBig = () => new DiscoveryError("toml_invalid", `${url} is over ${MAX_TOML_BYTES / 1024} KB.`);
  if (Number(response.headers.get("content-length")) > MAX_TOML_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw tooBig();
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_TOML_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw tooBig();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new DiscoveryError("toml_invalid", `${url} isn't UTF-8 text.`);
  }
}

/** Whether a Travel Rule endpoint is safe to post records to: https, or http on a loopback host, with no credentials. */
export function isTravelRuleEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname));
}

/** Reads the Travel Rule fields from a stellar.toml's text. Throws DiscoveryError when they're missing or invalid. */
export function readTravelRuleToml(text: string, source = "The stellar.toml"): TravelRuleToml {
  let data: Record<string, unknown>;
  try {
    data = parse(text) as Record<string, unknown>;
  } catch {
    throw new DiscoveryError("toml_invalid", `${source} isn't valid TOML.`);
  }
  const endpoint = data.TRAVEL_RULE_ENDPOINT;
  if (typeof endpoint !== "string" || !isTravelRuleEndpoint(endpoint)) {
    throw new DiscoveryError("toml_invalid", `${source} has no TRAVEL_RULE_ENDPOINT, or it isn't an https URL.`);
  }
  const key = typeof data.TRAVEL_RULE_ENCRYPTION_KEY === "string" ? base64ToBytes(data.TRAVEL_RULE_ENCRYPTION_KEY) : null;
  if (!key || key.length !== 32) {
    throw new DiscoveryError(
      "toml_invalid",
      `${source} has no TRAVEL_RULE_ENCRYPTION_KEY, or it isn't 32 bytes of base64.`,
    );
  }
  const docs = data.DOCUMENTATION;
  const orgName =
    typeof docs === "object" && docs !== null && typeof (docs as Record<string, unknown>).ORG_NAME === "string"
      ? ((docs as Record<string, unknown>).ORG_NAME as string).trim() || null
      : null;
  return {
    endpoint,
    encryptionKey: key,
    orgName,
    networkPassphrase: typeof data.NETWORK_PASSPHRASE === "string" ? data.NETWORK_PASSPHRASE : null,
    accounts: Array.isArray(data.ACCOUNTS) ? data.ACCOUNTS.filter((a): a is string => typeof a === "string") : [],
  };
}

/**
 * Finds a registered exchange: its registry entry (which must be active),
 * then the Travel Rule fields in the stellar.toml at its home domain. With
 * `networkPassphrase`, a toml that names another network is refused.
 */
export async function discoverVasp(
  registry: RegistryClient,
  id: string,
  options: FetchOptions & { networkPassphrase?: string } = {},
): Promise<DiscoveredVasp> {
  const vasp = await getVasp(registry, id);
  if (!vasp) throw new DiscoveryError("not_registered", `No exchange is registered as ${id}.`);
  if (!vasp.active) throw new DiscoveryError("inactive", `${id} is suspended in the registry.`);
  const { url, text } = await fetchStellarToml(vasp.home_domain, options);
  const toml = readTravelRuleToml(text, url);
  if (options.networkPassphrase && toml.networkPassphrase && toml.networkPassphrase !== options.networkPassphrase) {
    throw new DiscoveryError("wrong_network", `${url} is for another network ("${toml.networkPassphrase}").`);
  }
  return { id, admin: vasp.admin, homeDomain: vasp.home_domain, tomlUrl: url, ...toml };
}

/** The exchange an account belongs to, discovered; null when no exchange has linked it (a self-hosted wallet). */
export async function discoverVaspOf(
  registry: RegistryClient,
  account: string,
  options: FetchOptions & { networkPassphrase?: string } = {},
): Promise<DiscoveredVasp | null> {
  const id = await vaspOf(registry, account);
  return id === null ? null : discoverVasp(registry, id, options);
}

/** An exchange's stellar.toml with the Travel Rule fields, as Manifest's demo exchanges serve it. */
export function travelRuleToml(input: {
  networkPassphrase: string;
  accounts: string[];
  endpoint: string;
  /** The exchange's X25519 public key. */
  encryptionKey: Uint8Array;
  orgName: string;
  orgUrl?: string;
  orgDescription?: string;
}): string {
  const general = stringify({
    NETWORK_PASSPHRASE: input.networkPassphrase,
    ACCOUNTS: input.accounts,
    TRAVEL_RULE_ENDPOINT: input.endpoint,
    TRAVEL_RULE_ENCRYPTION_KEY: bytesToBase64(input.encryptionKey),
  });
  const documentation: Record<string, string> = { ORG_NAME: input.orgName };
  if (input.orgUrl) documentation.ORG_URL = input.orgUrl;
  if (input.orgDescription) documentation.ORG_DESCRIPTION = input.orgDescription;
  return [
    "# stellar.toml (SEP-1) of a Manifest demo exchange on Stellar testnet.",
    "# TRAVEL_RULE_ENDPOINT and TRAVEL_RULE_ENCRYPTION_KEY are fields Manifest",
    "# proposes: where to post Travel Rule records, and the X25519 key that",
    "# seals them for this exchange.",
    "",
    general.trimEnd(),
    "",
    stringify({ DOCUMENTATION: documentation }).trimEnd(),
    "",
  ].join("\n");
}
