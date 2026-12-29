import "server-only";
import { base64ToBytes, lowS, rawSignatureFromDer, type PasskeyAssertion } from "@manifest/sdk";
import { ApiError } from "./http";

/** Reads a wallet's signature from a request body: a short base64 or hex string. */
export function signatureFrom(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    throw new ApiError(400, "bad_request", "signature must be the wallet's signature, base64 or hex encoded.");
  }
  return value;
}

/**
 * Reads a passkey's answer from a request body: its authenticatorData,
 * clientDataJson and signature, base64 encoded, as navigator.credentials.get
 * returns them. The signature can be DER, as browsers give it, or 64 bytes;
 * either way it comes back as r and s with s low, as the wallet checks it.
 */
export function passkeyAssertionFrom(value: unknown): PasskeyAssertion {
  const shape = () =>
    new ApiError(
      400,
      "bad_request",
      "passkey must hold the passkey's authenticatorData, clientDataJson and signature, base64 encoded.",
    );
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw shape();
  const field = (name: string, maxBytes: number) => {
    const text = (value as Record<string, unknown>)[name];
    const bytes = typeof text === "string" && text.length <= maxBytes * 2 ? base64ToBytes(text) : null;
    if (!bytes || bytes.length === 0 || bytes.length > maxBytes) throw shape();
    return bytes;
  };
  const authenticatorData = field("authenticatorData", 1024);
  const clientDataJson = field("clientDataJson", 2048);
  const signature = field("signature", 80);
  try {
    return {
      authenticatorData,
      clientDataJson,
      signature: signature.length === 64 ? lowS(signature) : rawSignatureFromDer(signature),
    };
  } catch {
    throw new ApiError(400, "bad_signature", "The passkey's signature isn't a P-256 signature.");
  }
}
