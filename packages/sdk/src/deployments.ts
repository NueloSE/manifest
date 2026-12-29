/** Stellar testnet, where Manifest runs. */
export const testnet = {
  networkPassphrase: "Test SDF Network ; September 2015",
  rpcUrl: "https://soroban-testnet.stellar.org",
  /**
   * The Manifest registry contract. Testnet runs the wasm that CI built from
   * commit 3e119d9 (run 52417519587), and GitHub attested that build; "On
   * testnet" in the README shows how to check it.
   */
  registry: {
    contractId: "CBKNLG5FEABS5QEXY2Y3QTZFZSJ33CJQNHG2NM4Y6IALPONBZF4Z72SU",
    wasmHash: "37daa3a658c00cbd95dede80afd64ca0d980787563c9b4e990ced9fc6aba4a62",
  },
  /**
   * The passkey wallet's code, which each passkey wallet is deployed from:
   * the wasm CI built from commit 157dd9f (run 52547846752), which GitHub
   * attested. Unlike the registry, this contract builds to the same bytes on
   * macOS.
   */
  passkeyWallet: {
    wasmHash: "10f30760875b706d801a28d00e1925740c43a0f1be5ded034900b317f371b6f6",
  },
} as const;
