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
} as const;
