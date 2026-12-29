/** Stellar testnet, where Manifest runs. */
export const testnet = {
  networkPassphrase: "Test SDF Network ; September 2015",
  rpcUrl: "https://soroban-testnet.stellar.org",
  /**
   * The Manifest registry contract. Its code is this repo's: the wasm hash
   * on-chain is the SHA-256 of what `stellar contract build` makes from
   * contracts/registry with the pinned toolchain.
   */
  registry: {
    contractId: "CBGXRTMIQ5VNKOIRQWEZYXBB5MKJOH74W4AMJZGPYL6MBRIHRF7WB2PS",
    wasmHash: "3f4999cecf2d36a70f75e5651520666f8f1a00bff77f452fd3e0ef2379954eca",
  },
} as const;
