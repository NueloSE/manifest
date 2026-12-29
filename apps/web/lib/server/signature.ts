import "server-only";
import { ApiError } from "./http";

/** Reads a wallet's signature from a request body: a short base64 or hex string. */
export function signatureFrom(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    throw new ApiError(400, "bad_request", "signature must be the wallet's signature, base64 or hex encoded.");
  }
  return value;
}
