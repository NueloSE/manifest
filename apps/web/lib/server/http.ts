// Shared plumbing for the API routes: one error type with a plain-language
// message, JSON body parsing, and a wrapper that turns errors into responses.

import "server-only";
import { isBusyRpc } from "@manifest/sdk";
import { isTransferId } from "@/lib/transfer";
import { SetupNeededError } from "./config";

/** An error the caller can act on: its message is shown to the user as is. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** The request's JSON body as an object; throws a 400 ApiError for anything else. */
export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ApiError(400, "bad_request", "Send a JSON object.");
  }
  return body as Record<string, unknown>;
}

/** Reads a transfer ID: a u64 in decimal. */
export function transferIdFrom(value: unknown): string {
  if (typeof value !== "string" || !isTransferId(value)) {
    throw new ApiError(400, "bad_request", "transferId must be a transfer ID, such as the one the withdrawal returned.");
  }
  return value;
}

/** Runs a route's work and maps what it throws to a JSON error response. */
export async function respond(work: () => Promise<unknown>, status = 200): Promise<Response> {
  try {
    return Response.json(await work(), { status });
  } catch (error) {
    if (error instanceof ApiError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof SetupNeededError) {
      return Response.json({ error: error.message, code: "setup_needed", missing: error.missing }, { status: 503 });
    }
    if (isBusyRpc(error)) {
      const busy = networkBusy();
      return Response.json({ error: busy.message, code: busy.code }, { status: busy.status });
    }
    // Log the cause for the operator; send the user a plain message. Errors
    // here come from the network or the SDK and never contain keys.
    console.error(error);
    return Response.json(
      { error: "Something went wrong on our side. Try again in a moment.", code: "internal" },
      { status: 500 },
    );
  }
}

/** Reads a registry ID from a route parameter, such as exchange_b. */
export function vaspIdFrom(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z0-9_]{1,32}$/.test(value)) {
    throw new ApiError(400, "bad_request", "That isn't an exchange's registry ID, such as exchange_b.");
  }
  return value;
}

/**
 * Turns a failed Stellar call into a message a person can act on. Known
 * contract errors get their own words; anything else is logged and named.
 */
export function failedOnStellar(what: string, error: unknown, known: Record<number, ApiError> = {}): ApiError {
  if (isBusyRpc(error)) return networkBusy();
  const detail = error instanceof Error ? error.message : String(error);
  for (const [code, apiError] of Object.entries(known)) {
    if (new RegExp(`Error\\(Contract, #${code}\\)`).test(detail)) return apiError;
  }
  console.error(`The ${what} failed:`, error);
  const reason = detail.split("\n")[0]!.slice(0, 200);
  return new ApiError(502, "network", `Stellar testnet didn't accept the ${what} (${reason}). Try again.`);
}

/**
 * Stellar's RPC stayed busy while the library kept asking for a while, as
 * testnet's can under load ("preflight queue full; retry later").
 */
export function networkBusy(): ApiError {
  return new ApiError(503, "network_busy", "Stellar testnet is busy right now. Try again in a moment.");
}
