// Network settings, read from the environment with testnet defaults.
// Every value here is public; secrets never go in NEXT_PUBLIC_ variables.

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";

export const stellarConfig = {
  network: process.env.NEXT_PUBLIC_STELLAR_NETWORK ?? "testnet",
  networkPassphrase: process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE ?? TESTNET_PASSPHRASE,
  rpcUrl: process.env.NEXT_PUBLIC_STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org",
  horizonUrl: process.env.NEXT_PUBLIC_STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org",
};

/**
 * Whether a value has the shape of a Stellar secret key (S and 55 more base32
 * characters), so a page can refuse one pasted by mistake instead of sending it.
 */
export function looksLikeSecretKey(value: string): boolean {
  return /^S[A-Z2-7]{55}$/i.test(value.trim());
}
