// Canonical JSON and SHA-256: the two pieces behind every hash Manifest puts
// on-chain, so two programs that agree on a value always agree on its hash.

import { hash } from "@stellar/stellar-sdk";

/**
 * Serializes a value as canonical JSON: object keys sorted by UTF-16 code
 * unit at every level, and no whitespace. For the values it accepts this is
 * the JSON Canonicalization Scheme (RFC 8785).
 *
 * Object properties set to `undefined` are left out, as in JSON.stringify.
 * Anything JSON can't carry exactly throws instead: non-finite numbers,
 * bigints, functions, symbols, `undefined` in an array, and objects other
 * than plain objects and arrays (a Date or a Uint8Array, say).
 */
export function canonicalJson(value: unknown): string {
  return serialize(value, "$");
}

function serialize(value: unknown, path: string): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${path} is not a finite number`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item, i) => {
      if (item === undefined) throw new TypeError(`${path}[${i}] is undefined`);
      return serialize(item, `${path}[${i}]`);
    });
    return `[${items.join(",")}]`;
  }
  if (typeof value === "object" && isPlainObject(value)) {
    const entries = Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => {
        const item = (value as Record<string, unknown>)[key];
        return `${JSON.stringify(key)}:${serialize(item, `${path}.${key}`)}`;
      });
    return `{${entries.join(",")}}`;
  }
  throw new TypeError(`${path} can't be written as canonical JSON (${describe(value)})`);
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function describe(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "object" && value !== null) return value.constructor?.name ?? "object";
  return typeof value;
}

/** SHA-256 of raw bytes, or of a string's UTF-8 bytes. */
export function sha256(data: Uint8Array | string): Uint8Array {
  return hash(typeof data === "string" ? new TextEncoder().encode(data) : data);
}
