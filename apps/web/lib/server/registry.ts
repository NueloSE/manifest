// What /registry shows, each part read from the contract: its admin, the code
// it runs, the demo's two exchanges, and who holds an address someone asks
// about. The contract has no call that lists exchanges, so the page asks
// about the two this server runs, as an exchange would: by account and ID.

import "server-only";
import { StrKey } from "@stellar/stellar-sdk";
import { stellarTomlUrl, testnet, type Vasp } from "@manifest/sdk";
import { looksLikeSecretKey } from "@/lib/stellar";
import { exchangeName } from "@/lib/transfer";
import type { Chain } from "./chain";
import type { ServerConfig } from "./config";

export interface RegistryExchange {
  /** Its registry ID. */
  id: string;
  name: string;
  /** The account this server runs it with. */
  account: string;
  /** What get_vasp answers, or null when the registry has no exchange with this ID. */
  vasp: Vasp | null;
  /** Its stellar.toml, from its home domain; null without a home domain that names one. */
  tomlUrl: string | null;
  /** What vasp_of answers for its account. */
  linkedTo: string | null;
}

export interface RegistryView {
  contractId: string;
  admin: string;
  /** The SHA-256 of the wasm the contract runs, as Stellar reports it. */
  wasmHash: string | null;
  /** The hash of the build CI made and GitHub attested. */
  attestedHash: string;
  exchanges: RegistryExchange[];
}

export async function loadRegistry({ config, chain }: { config: ServerConfig; chain: Chain }): Promise<RegistryView> {
  const [info, exchanges] = await Promise.all([
    chain.registryInfo(),
    Promise.all(
      [config.exchangeA, config.exchangeB].map(async ({ id, keypair }): Promise<RegistryExchange> => {
        const account = keypair.publicKey();
        const [vasp, linkedTo] = await Promise.all([chain.getVasp(id), chain.vaspOf(account)]);
        return { id, name: exchangeName(id), account, vasp, tomlUrl: vasp && tomlUrlOf(vasp.home_domain), linkedTo };
      }),
    ),
  ]);
  return { contractId: config.registryId, ...info, attestedHash: testnet.registry.wasmHash, exchanges };
}

/** What the registry says about an address someone asked about. */
export type AddressLookup =
  | { kind: "invalid"; input: string }
  /** A secret key pasted by mistake: the page mustn't show it again. */
  | { kind: "secret" }
  | { kind: "exchange"; address: string; id: string; vasp: Vasp | null; tomlUrl: string | null }
  | { kind: "unlinked"; address: string };

/** Asks vasp_of about an account (G...) or contract (C...) address, then get_vasp about its exchange. */
export async function lookUpAddress(chain: Chain, input: string): Promise<AddressLookup> {
  const address = input.trim().toUpperCase();
  if (looksLikeSecretKey(address)) return { kind: "secret" };
  if (!StrKey.isValidEd25519PublicKey(address) && !StrKey.isValidContract(address)) {
    return { kind: "invalid", input: input.trim() };
  }
  const id = await chain.vaspOf(address);
  if (!id) return { kind: "unlinked", address };
  const vasp = await chain.getVasp(id);
  return { kind: "exchange", address, id, vasp, tomlUrl: vasp && tomlUrlOf(vasp.home_domain) };
}

function tomlUrlOf(homeDomain: string): string | null {
  try {
    return stellarTomlUrl(homeDomain);
  } catch {
    return null;
  }
}
