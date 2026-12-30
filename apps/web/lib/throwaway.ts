// Throwaway testnet wallets for the payouts page, so anyone can try both
// sides without a wallet app. The browser makes the key, Friendbot funds the
// account with test XLM, and the key stays in this tab's sessionStorage: it
// never leaves the browser and is gone when the tab closes. Testnet only.

import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { signSep53Message } from "@manifest/sdk";
import { TESTNET_PASSPHRASE } from "./stellar";

const FRIENDBOT_URL = "https://friendbot.stellar.org";
const PREFIX = "manifest:throwaway:";

/** Whether throwaway wallets work on this network: Friendbot funds testnet only. */
export function throwawaySupported(networkPassphrase: string): boolean {
  return networkPassphrase === TESTNET_PASSPHRASE;
}

/** Puts an account on testnet with Friendbot's 10,000 test XLM. */
export async function fundWithFriendbot(networkPassphrase: string, address: string): Promise<void> {
  if (!throwawaySupported(networkPassphrase)) throw new Error("Friendbot funds testnet accounts only.");
  const response = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(address)}`);
  if (!response.ok) {
    throw new Error(`Friendbot didn't fund the wallet (HTTP ${response.status}). Try again in a moment.`);
  }
}

/** Makes a key, funds its account with Friendbot and keeps the key in this tab. Returns the address. */
export async function makeThrowawayWallet(networkPassphrase: string): Promise<string> {
  const keypair = Keypair.random();
  await fundWithFriendbot(networkPassphrase, keypair.publicKey());
  sessionStorage.setItem(PREFIX + keypair.publicKey(), keypair.secret());
  notify();
  return keypair.publicKey();
}

// The addresses whose keys this tab holds, as a store for useSyncExternalStore.
const listeners = new Set<() => void>();
let snapshot: { key: string; addresses: string[] } = { key: "", addresses: [] };

/** For the server render and the first browser render: no throwaway wallets. */
export const noThrowaways: string[] = [];

/** The addresses whose keys this tab holds. The same array until that changes. */
export function throwawayAddresses(): string[] {
  const addresses: string[] = [];
  for (let i = 0; i < sessionStorage.length; i++) {
    const key = sessionStorage.key(i);
    if (key?.startsWith(PREFIX)) addresses.push(key.slice(PREFIX.length));
  }
  addresses.sort();
  const key = addresses.join(",");
  if (key !== snapshot.key) snapshot = { key, addresses };
  return snapshot.addresses;
}

export function subscribeToThrowaways(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** Signs a transaction with the throwaway key of its source; returns the signed XDR. */
export async function throwawaySignTransaction(
  networkPassphrase: string,
  address: string,
  transactionXdr: string,
): Promise<string> {
  const transaction = TransactionBuilder.fromXDR(transactionXdr, networkPassphrase);
  transaction.sign(keypairOf(address));
  return transaction.toXDR();
}

/** Signs a SEP-53 message with the throwaway key; returns the signature in base64. */
export async function throwawaySignMessage(address: string, message: string): Promise<string> {
  return signSep53Message(keypairOf(address), message);
}

function keypairOf(address: string): Keypair {
  const secret = sessionStorage.getItem(PREFIX + address);
  if (secret === null) throw new Error("This tab no longer holds the throwaway wallet's key. Make a new one.");
  const keypair = Keypair.fromSecret(secret);
  if (keypair.publicKey() !== address) throw new Error("The saved key doesn't match this wallet.");
  return keypair;
}
