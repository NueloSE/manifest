// Byte helpers that work the same in Node and in the browser (no Buffer).

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Decodes standard base64; returns null when the input is not valid base64. */
export function base64ToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) return null;
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Decodes an even-length hex string; returns null for anything else. */
export function hexToBytes(value: string): Uint8Array | null {
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(value)) return null;
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

export type SignatureEncoding = "base64" | "hex";

/**
 * Decodes a 64-byte ed25519 signature. Wallets return signatures as base64 or
 * hex, so both are accepted. Returns null unless the result is exactly 64 bytes.
 */
export function decodeSignature(
  signature: string,
): { bytes: Uint8Array; encoding: SignatureEncoding } | null {
  const trimmed = signature.trim();
  if (/^[0-9a-fA-F]{128}$/.test(trimmed)) {
    const bytes = hexToBytes(trimmed);
    return bytes ? { bytes, encoding: "hex" } : null;
  }
  const bytes = base64ToBytes(trimmed);
  return bytes && bytes.length === 64 ? { bytes, encoding: "base64" } : null;
}
