// Passkeys in the browser, for passkey wallets: make one, and sign with it.
// WebAuthn keeps the private key with the person (the device, a phone or a
// password manager), behind Touch ID, Face ID, Windows Hello or a PIN. This
// page sees only the public key and the signatures.
//
// The browser remembers which wallet goes with which passkey, so a visitor
// who comes back finds their wallet. That's only a convenience: the wallet's
// address comes from its public key, and the contract checks every signature.

// The SDK brings the Stellar SDK with it, so it loads on first use, like the
// wallet kit, and the page stays light for everyone else.
type Sdk = typeof import("@manifest/sdk");
let sdkPromise: Promise<Sdk> | null = null;

function loadSdk(): Promise<Sdk> {
  sdkPromise ??= import("@manifest/sdk").catch((error: unknown) => {
    // Let the next call try again, for example after a network blip.
    sdkPromise = null;
    throw error;
  });
  return sdkPromise;
}

/** Starts loading what a passkey needs, so signing doesn't wait for it later. */
export function preloadPasskeyCode(): void {
  loadSdk().catch(() => {
    // The call that needs it reports the failure.
  });
}

/** ES256: ECDSA with P-256 and SHA-256, the only kind the wallet contract checks. */
const ES256 = -7;
const STORE_KEY = "manifest.passkey-wallets";

/** A passkey wallet this browser made. */
export interface SavedPasskeyWallet {
  /** The wallet contract (C...). */
  address: string;
  /** The passkey's credential ID, base64url, so the browser asks for the right passkey. */
  credentialId: string;
  createdAt: string;
}

/** The passkey's answer, as the API takes it: each field base64. */
export interface PasskeyAnswer {
  authenticatorData: string;
  clientDataJson: string;
  /** DER-encoded, as the browser returns it; the server converts it. */
  signature: string;
}

/** Whether this browser can make and use passkeys on this page. */
export function passkeysSupported(): boolean {
  return (
    window.isSecureContext &&
    typeof window.PublicKeyCredential === "function" &&
    typeof navigator.credentials?.create === "function"
  );
}

/**
 * Makes a passkey for a new wallet. Returns its credential ID and its public
 * key, an uncompressed P-256 point (65 bytes).
 */
export async function createPasskey(): Promise<{ credentialId: string; publicKey: Uint8Array }> {
  // The prompt comes first, while the click that started it still counts.
  const day = new Date().toISOString().slice(0, 10);
  const credential = await navigator.credentials.create({
    publicKey: {
      // Nothing checks this challenge: the wallet needs only the public key.
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: "Manifest demo" },
      user: {
        id: crypto.getRandomValues(new Uint8Array(16)),
        name: `Manifest testnet wallet (${day})`,
        displayName: `Manifest testnet wallet (${day})`,
      },
      pubKeyCredParams: [{ type: "public-key", alg: ES256 }],
      authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
      attestation: "none",
      timeout: 120_000,
    },
  });
  if (!(credential instanceof PublicKeyCredential)) throw new Error("The browser didn't make a passkey. Try again.");
  const response = credential.response as AuthenticatorAttestationResponse;
  if (typeof response.getPublicKey !== "function") {
    throw new Error("This browser can't share a passkey's public key. Update it, or try another browser.");
  }
  const spki = response.getPublicKey();
  if (response.getPublicKeyAlgorithm() !== ES256 || spki === null) {
    throw new Error("This passkey doesn't use P-256, which the wallet needs. Try another device or password manager.");
  }
  const { passkeyPublicKeyFromSpki } = await loadSdk();
  return {
    credentialId: base64url(new Uint8Array(credential.rawId)),
    publicKey: passkeyPublicKeyFromSpki(new Uint8Array(spki)),
  };
}

/**
 * What the passkey signs for an authorization entry: SHA-256 of its preimage,
 * the same 32 bytes the network hands to the wallet's __check_auth.
 */
export async function passkeyChallengeFor(preimageXdr: string): Promise<Uint8Array> {
  const { passkeyChallenge } = await loadSdk();
  return passkeyChallenge(preimageXdr);
}

/**
 * Signs a 32-byte challenge with a wallet's passkey. Without a credential ID,
 * the browser offers every passkey this site made.
 */
export async function signWithPasskey(challenge: Uint8Array, credentialId: string | null): Promise<PasskeyAnswer> {
  const id = credentialId === null ? null : base64urlToBytes(credentialId);
  const credential = await navigator.credentials.get({
    publicKey: {
      challenge: new Uint8Array(challenge),
      allowCredentials: id ? [{ type: "public-key", id }] : [],
      userVerification: "preferred",
      timeout: 120_000,
    },
  });
  if (!(credential instanceof PublicKeyCredential)) throw new Error("The passkey didn't sign. Try again.");
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    authenticatorData: base64(new Uint8Array(response.authenticatorData)),
    clientDataJson: base64(new Uint8Array(response.clientDataJSON)),
    signature: base64(new Uint8Array(response.signature)),
  };
}

/**
 * Whether a passkey prompt ended without an answer: the person closed it, it
 * timed out, or the device had no passkey to offer. Browsers don't say which.
 */
export function isPasskeyCancel(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError");
}

/** What went wrong with a passkey, in plain words. */
export function passkeyErrorText(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotSupportedError") {
      return "This browser or device can't make the kind of passkey the wallet needs (P-256). Try another browser, or your phone.";
    }
    if (error.name === "SecurityError") {
      return "The browser refused passkeys on this address. Open the site over https, by its name.";
    }
    if (error.name === "InvalidStateError") return "This device already has that passkey. Try again.";
  }
  return error instanceof Error ? error.message : String(error);
}

// --- The wallets this browser made -----------------------------------------
// A small store for React's useSyncExternalStore: the page re-renders when a
// wallet is saved here or in another tab.

const NONE: SavedPasskeyWallet[] = [];
const listeners = new Set<() => void>();
let wallets: SavedPasskeyWallet[] | null = null;

/** The wallets this browser made, newest first. */
export function savedPasskeyWallets(): SavedPasskeyWallet[] {
  wallets ??= readWallets();
  return wallets;
}

/** What the server renders: it can't see the browser's storage. */
export function noSavedPasskeyWallets(): SavedPasskeyWallet[] {
  return NONE;
}

export function subscribeToPasskeyWallets(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORE_KEY && event.key !== null) return;
    wallets = readWallets();
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Remembers a wallet, newest first, replacing any earlier record of the same address. */
export function savePasskeyWallet(wallet: SavedPasskeyWallet): void {
  wallets = [wallet, ...savedPasskeyWallets().filter((saved) => saved.address !== wallet.address)].slice(0, 10);
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(wallets));
  } catch {
    // Private browsing can refuse storage; the wallet still works this visit.
  }
  for (const listener of listeners) listener();
}

function readWallets(): SavedPasskeyWallet[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORE_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter(isSavedWallet) : [];
  } catch {
    return [];
  }
}

function isSavedWallet(value: unknown): value is SavedPasskeyWallet {
  if (typeof value !== "object" || value === null) return false;
  const wallet = value as Record<string, unknown>;
  return (
    typeof wallet.address === "string" &&
    /^C[A-Z2-7]{55}$/.test(wallet.address) &&
    typeof wallet.credentialId === "string" &&
    typeof wallet.createdAt === "string"
  );
}

// --- Encodings ---------------------------------------------------------------

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64url(bytes: Uint8Array): string {
  return base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlToBytes(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
