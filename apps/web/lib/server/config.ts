// Server-side settings: the registry this app uses, Exchange A's key, the
// DEMOEUR asset and the demo customer's key. `npm run setup` writes them to
// apps/web/.env.local. They're read per request, so a deployment picks up
// new values without a rebuild.

import "server-only";
import { Asset, Keypair, StrKey } from "@stellar/stellar-sdk";
import { stellarConfig } from "@/lib/stellar";

export const EXCHANGE_A_ID = "exchange_a";
export const DEMOEUR_CODE = "DEMOEUR";

export interface ServerConfig {
  networkPassphrase: string;
  rpcUrl: string;
  /** The registry contract (C...). */
  registryId: string;
  /** Exchange A: its registry ID, and the key of its account, which pays withdrawals and fees. */
  exchangeA: { id: string; keypair: Keypair };
  /** The demo euro, issued by setup. */
  demoeur: Asset;
  /** The demo customer, Ana, whose wallet this server holds so anyone can try the demo. */
  demoAna: Keypair | null;
}

/** Thrown when the environment lacks what `npm run setup` writes. */
export class SetupNeededError extends Error {
  readonly missing: string[];
  constructor(missing: string[]) {
    super(
      `This app isn't set up yet (${missing.join(", ")} missing). ` +
        "Run `npm run setup`, then restart `npm run dev`.",
    );
    this.name = "SetupNeededError";
    this.missing = missing;
  }
}

type Env = Record<string, string | undefined>;

/** Reads and checks the server settings. Throws SetupNeededError naming what's missing or invalid. */
export function serverConfig(env: Env = process.env): ServerConfig {
  const missing: string[] = [];
  const text = (name: string, valid: (value: string) => boolean) => {
    const value = env[name]?.trim();
    if (!value || !valid(value)) missing.push(name);
    return value ?? "";
  };

  const registryId = text("MANIFEST_REGISTRY_CONTRACT_ID", StrKey.isValidContract);
  const exchangeSecret = text("EXCHANGE_A_SECRET_KEY", StrKey.isValidEd25519SecretSeed);
  const issuer = text("DEMOEUR_ISSUER", StrKey.isValidEd25519PublicKey);
  if (missing.length > 0) throw new SetupNeededError(missing);

  // The demo wallet is optional: without it, only the own-wallet path works.
  const anaSecret = env.DEMO_ANA_SECRET_KEY?.trim();
  const demoAna = anaSecret && StrKey.isValidEd25519SecretSeed(anaSecret) ? Keypair.fromSecret(anaSecret) : null;

  return {
    networkPassphrase: env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE ?? stellarConfig.networkPassphrase,
    rpcUrl: env.NEXT_PUBLIC_STELLAR_RPC_URL ?? stellarConfig.rpcUrl,
    registryId,
    exchangeA: { id: EXCHANGE_A_ID, keypair: Keypair.fromSecret(exchangeSecret) },
    demoeur: new Asset(DEMOEUR_CODE, issuer),
    demoAna,
  };
}
