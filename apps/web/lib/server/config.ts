// Server-side settings: the registry this app uses, both exchanges' keys,
// the DEMOEUR asset and the demo customer's key. `npm run setup` writes them
// to apps/web/.env.local. They're read per request, so a deployment picks up
// new values without a rebuild.

import "server-only";
import { Asset, Keypair, StrKey } from "@stellar/stellar-sdk";
import { DEMO_TOKEN, base64ToBytes, boxKeyPair, demoTokenAddress, testnet, type BoxKeyPair } from "@manifest/sdk";
import { stellarConfig } from "@/lib/stellar";

export const EXCHANGE_A_ID = "exchange_a";
export const EXCHANGE_B_ID = "exchange_b";
export const DEMOEUR_CODE = "DEMOEUR";

/** One demo exchange, as this server runs it. */
export interface ExchangeConfig {
  /** Its registry ID. */
  id: string;
  /** Its Stellar account, which is also its admin in the registry: it pays, commits and decides. */
  keypair: Keypair;
  /** Its X25519 key pair for Travel Rule records; the public half is in its stellar.toml. */
  box: BoxKeyPair;
}

export interface ServerConfig {
  networkPassphrase: string;
  rpcUrl: string;
  /** The registry contract (C...). */
  registryId: string;
  /** Exchange A, in Spain: pays withdrawals and fees, and sends Travel Rule records. */
  exchangeA: ExchangeConfig;
  /** Exchange B, in Brazil: receives Travel Rule records and accepts or rejects them. */
  exchangeB: ExchangeConfig;
  /** The demo euro, issued by setup. */
  demoeur: Asset;
  /** The demo customer, Ana, whose wallet this server holds so anyone can try the demo. */
  demoAna: Keypair | null;
  /** The hash of the passkey wallet's code on the network, which new passkey wallets deploy from. */
  passkeyWalletWasmHash: string;
  /**
   * The demo token (TREUR), which pays between exchanges only for transfers
   * the registry shows as accepted. Setup deploys it from the DEMOEUR
   * issuer's account, so its address follows from the issuer and the
   * registry. `wasmHash` is the code it should run.
   */
  demoToken: { code: string; contractId: string; wasmHash: string };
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

  const isBoxKey = (value: string) => base64ToBytes(value)?.length === 32;

  const registryId = text("MANIFEST_REGISTRY_CONTRACT_ID", StrKey.isValidContract);
  const exchangeASecret = text("EXCHANGE_A_SECRET_KEY", StrKey.isValidEd25519SecretSeed);
  const exchangeBSecret = text("EXCHANGE_B_SECRET_KEY", StrKey.isValidEd25519SecretSeed);
  const exchangeABox = text("EXCHANGE_A_BOX_SECRET_KEY", isBoxKey);
  const exchangeBBox = text("EXCHANGE_B_BOX_SECRET_KEY", isBoxKey);
  const issuer = text("DEMOEUR_ISSUER", StrKey.isValidEd25519PublicKey);
  if (missing.length > 0) throw new SetupNeededError(missing);

  // The demo wallet is optional: without it, only the own-wallet path works.
  const anaSecret = env.DEMO_ANA_SECRET_KEY?.trim();
  const demoAna = anaSecret && StrKey.isValidEd25519SecretSeed(anaSecret) ? Keypair.fromSecret(anaSecret) : null;

  const networkPassphrase = env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE ?? stellarConfig.networkPassphrase;
  return {
    networkPassphrase,
    rpcUrl: env.NEXT_PUBLIC_STELLAR_RPC_URL ?? stellarConfig.rpcUrl,
    registryId,
    exchangeA: { id: EXCHANGE_A_ID, keypair: Keypair.fromSecret(exchangeASecret), box: boxKeyPair(exchangeABox) },
    exchangeB: { id: EXCHANGE_B_ID, keypair: Keypair.fromSecret(exchangeBSecret), box: boxKeyPair(exchangeBBox) },
    demoeur: new Asset(DEMOEUR_CODE, issuer),
    demoAna,
    // CI's build unless setup had to upload a local one, after a testnet reset.
    passkeyWalletWasmHash: wasmHash(env.MANIFEST_PASSKEY_WALLET_WASM_HASH) ?? testnet.passkeyWallet.wasmHash,
    demoToken: {
      code: DEMO_TOKEN.symbol,
      contractId: demoTokenAddress({ admin: issuer, registryId, networkPassphrase }),
      wasmHash: wasmHash(env.MANIFEST_DEMO_TOKEN_WASM_HASH) ?? testnet.demoToken.wasmHash,
    },
  };
}

/** A wasm hash from the environment, or null when it's unset or not 64 hex characters. */
function wasmHash(value: string | undefined): string | null {
  const hash = value?.trim() ?? "";
  return /^[0-9a-f]{64}$/.test(hash) ? hash : null;
}

/** The exchange this server runs under a registry ID, or null if it runs none. */
export function exchangeById(config: ServerConfig, id: string): ExchangeConfig | null {
  return [config.exchangeA, config.exchangeB].find((exchange) => exchange.id === id) ?? null;
}
