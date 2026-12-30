// What a page may know about this deployment. Public values only: the server
// builds it in lib/server/public-config.ts.

export type PublicConfig =
  | {
      ready: true;
      networkPassphrase: string;
      /** The registry contract (C...). */
      registryId: string;
      /** Exchange A: its registry ID and its Stellar account. */
      exchange: { id: string; account: string };
      /** Exchange B, which receives transfers from Exchange A in story 2. */
      exchangeB: { id: string; account: string };
      /** The demo customer's wallet, or null when this server has no demo wallet. */
      demoWallet: { address: string } | null;
      /** DEMOEUR, and its token contract (C...), which pays contract wallets. */
      demoeur: { code: string; issuer: string; contract: string };
      /** The hash of the code passkey wallets run. */
      passkeyWalletWasmHash: string;
      /** The demo token (TREUR), which pays between exchanges; `wasmHash` is the code it should run. */
      demoToken: { code: string; contract: string; wasmHash: string };
      proofThresholdEur: number;
    }
  | {
      ready: false;
      /** What to do, in plain words. */
      error: string;
      /** The settings that are missing or invalid. */
      missing: string[];
    };

export type ReadyConfig = Extract<PublicConfig, { ready: true }>;
