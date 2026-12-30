// The public part of the server settings, for /api/config and the pages.

import "server-only";
import type { PublicConfig } from "@/lib/public-config";
import { PROOF_THRESHOLD_EUR } from "@/lib/withdrawal";
import { SetupNeededError, serverConfig } from "./config";

export function publicConfig(): PublicConfig {
  try {
    const config = serverConfig();
    return {
      ready: true,
      networkPassphrase: config.networkPassphrase,
      registryId: config.registryId,
      exchange: { id: config.exchangeA.id, account: config.exchangeA.keypair.publicKey() },
      exchangeB: { id: config.exchangeB.id, account: config.exchangeB.keypair.publicKey() },
      demoWallet: config.demoAna ? { address: config.demoAna.publicKey() } : null,
      // DEMOEUR is a credit asset, so it always has an issuer.
      demoeur: {
        code: config.demoeur.getCode(),
        issuer: config.demoeur.getIssuer()!,
        contract: config.demoeur.contractId(config.networkPassphrase),
      },
      passkeyWalletWasmHash: config.passkeyWalletWasmHash,
      demoToken: {
        code: config.demoToken.code,
        contract: config.demoToken.contractId,
        wasmHash: config.demoToken.wasmHash,
      },
      proofThresholdEur: PROOF_THRESHOLD_EUR,
    };
  } catch (error) {
    if (error instanceof SetupNeededError) return { ready: false, error: error.message, missing: error.missing };
    throw error;
  }
}
