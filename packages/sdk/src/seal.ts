// Sealing a Travel Rule record for the receiving exchange, and opening it.
//
//   payload_hash = SHA-256(salt ‖ canonical JSON of the record)
//
// The sending exchange commits that hash on-chain and sends the record,
// with its salt, inside a nacl.box (X25519, XSalsa20-Poly1305) from its own
// key to the receiver's published key. The salt stops anyone guessing a
// record from its hash; the hash lets either side prove later exactly what
// was sent.

import nacl from "tweetnacl";
import { canonicalJson, sha256 } from "./canonical.ts";
import { base64ToBytes, bytesToBase64, bytesToHex, hexToBytes } from "./encoding.ts";
import { parseRecord, RecordFormatError, type TravelRuleRecord } from "./records.ts";

export const ENVELOPE_VERSION = 1;
export const SALT_BYTES = 32;
/** The most ciphertext one envelope may carry; a record is a few kilobytes. */
export const MAX_CIPHERTEXT_BYTES = 64 * 1024;

/** What the sending exchange posts to the receiver's inbox. Bytes are base64. */
export interface Envelope {
  version: typeof ENVELOPE_VERSION;
  transfer_id: string;
  from_vasp: string;
  to_vasp: string;
  /** The sender's X25519 public key. The receiver checks it against the sender's stellar.toml. */
  sender_key: string;
  box_nonce: string;
  ciphertext: string;
}

export interface SealedRecord {
  envelope: Envelope;
  payloadHash: Uint8Array;
  salt: Uint8Array;
}

export interface OpenedRecord {
  record: TravelRuleRecord;
  salt: Uint8Array;
  /** Recomputed from the record and salt: compare it with the hash committed on-chain. */
  payloadHash: Uint8Array;
}

export type EnvelopeErrorCode =
  | "bad_envelope"
  | "wrong_sender_key"
  | "cannot_decrypt"
  | "bad_record"
  | "mismatch";

/** An envelope that can't be opened or doesn't hold what it claims; the message says why in plain words. */
export class EnvelopeError extends Error {
  readonly code: EnvelopeErrorCode;
  constructor(code: EnvelopeErrorCode, message: string) {
    super(message);
    this.name = "EnvelopeError";
    this.code = code;
  }
}

// --- Keys --------------------------------------------------------------------

export interface BoxKeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

/** An exchange's encryption key pair from its 32-byte secret key, raw or base64. */
export function boxKeyPair(secretKey: Uint8Array | string): BoxKeyPair {
  const bytes = typeof secretKey === "string" ? base64ToBytes(secretKey) : secretKey;
  if (!bytes || bytes.length !== nacl.box.secretKeyLength) {
    throw new TypeError("An encryption secret key is 32 bytes (44 characters of base64).");
  }
  return nacl.box.keyPair.fromSecretKey(bytes);
}

/** A new random encryption secret key, base64. */
export function newBoxSecretKey(): string {
  return bytesToBase64(randomBytes(nacl.box.secretKeyLength));
}

// --- Hashing -----------------------------------------------------------------

/** SHA-256 of the salt followed by the record's canonical JSON: the hash `commit` puts on-chain. */
export function payloadHash(record: TravelRuleRecord, salt: Uint8Array): Uint8Array {
  if (salt.length !== SALT_BYTES) throw new TypeError(`The salt must be ${SALT_BYTES} bytes.`);
  const json = new TextEncoder().encode(canonicalJson(record));
  const data = new Uint8Array(salt.length + json.length);
  data.set(salt);
  data.set(json, salt.length);
  return sha256(data);
}

// --- Sealing -----------------------------------------------------------------

/**
 * Seals a record for the receiving exchange. The envelope's transfer ID and
 * exchanges come from the record, so they always agree with it.
 */
export function sealRecord(input: {
  record: TravelRuleRecord;
  senderSecretKey: Uint8Array;
  recipientPublicKey: Uint8Array;
  /** For tests only: a fixed salt and nonce. Leave out to draw random ones. */
  salt?: Uint8Array;
  nonce?: Uint8Array;
}): SealedRecord {
  const { record } = input;
  if (input.recipientPublicKey.length !== nacl.box.publicKeyLength) {
    throw new TypeError("The recipient's encryption key must be 32 bytes.");
  }
  const sender = boxKeyPair(input.senderSecretKey);
  const salt = input.salt ?? randomBytes(SALT_BYTES);
  const nonce = input.nonce ?? randomBytes(nacl.box.nonceLength);
  const hash = payloadHash(record, salt);

  const plaintext = new TextEncoder().encode(canonicalJson({ record, salt: bytesToHex(salt) }));
  const ciphertext = nacl.box(plaintext, nonce, input.recipientPublicKey, sender.secretKey);
  return {
    envelope: {
      version: ENVELOPE_VERSION,
      transfer_id: record.transfer.transferId,
      from_vasp: record.transfer.originatingVasp,
      to_vasp: record.transfer.beneficiaryVasp,
      sender_key: bytesToBase64(sender.publicKey),
      box_nonce: bytesToBase64(nonce),
      ciphertext: bytesToBase64(ciphertext),
    },
    payloadHash: hash,
    salt,
  };
}

// --- Opening -----------------------------------------------------------------

/** Checks that a value, such as a request body, is an envelope, and returns it typed. Throws EnvelopeError. */
export function parseEnvelope(value: unknown): Envelope {
  const bad = (problem: string) => new EnvelopeError("bad_envelope", `This isn't a Manifest envelope: ${problem}.`);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw bad("send a JSON object");
  const v = value as Record<string, unknown>;
  if (v.version !== ENVELOPE_VERSION) throw bad(`version must be ${ENVELOPE_VERSION}`);
  if (!isTransferId(v.transfer_id)) throw bad("transfer_id must be a u64 in decimal");
  for (const field of ["from_vasp", "to_vasp"] as const) {
    if (!isVaspId(v[field])) throw bad(`${field} must be a registry ID such as exchange_a`);
  }
  if (bytesOf(v.sender_key)?.length !== nacl.box.publicKeyLength) throw bad("sender_key must be 32 bytes of base64");
  if (bytesOf(v.box_nonce)?.length !== nacl.box.nonceLength) throw bad("box_nonce must be 24 bytes of base64");
  const ciphertext = bytesOf(v.ciphertext);
  if (!ciphertext || ciphertext.length <= nacl.box.overheadLength) throw bad("ciphertext must be base64");
  if (ciphertext.length > MAX_CIPHERTEXT_BYTES) throw bad(`ciphertext is over ${MAX_CIPHERTEXT_BYTES / 1024} KB`);
  return {
    version: ENVELOPE_VERSION,
    transfer_id: v.transfer_id,
    from_vasp: v.from_vasp as string,
    to_vasp: v.to_vasp as string,
    sender_key: v.sender_key as string,
    box_nonce: v.box_nonce as string,
    ciphertext: v.ciphertext as string,
  };
}

/**
 * Opens an envelope as the receiving exchange. `senderPublicKey` is the key
 * the sender publishes in its stellar.toml, not the one the envelope names:
 * only the holder of that key's secret could have sealed what opens with
 * it. Also checks that the record inside is for the transfer and exchanges
 * the envelope names, and recomputes the payload hash.
 */
export function openEnvelope(input: {
  envelope: Envelope;
  recipientSecretKey: Uint8Array;
  senderPublicKey: Uint8Array;
}): OpenedRecord {
  const envelope = parseEnvelope(input.envelope);
  if (!sameBytes(bytesOf(envelope.sender_key)!, input.senderPublicKey)) {
    throw new EnvelopeError(
      "wrong_sender_key",
      `The envelope's sender key isn't the one ${envelope.from_vasp} publishes, so it can't be from ${envelope.from_vasp}.`,
    );
  }
  const recipient = boxKeyPair(input.recipientSecretKey);
  const plaintext = nacl.box.open(
    bytesOf(envelope.ciphertext)!,
    bytesOf(envelope.box_nonce)!,
    input.senderPublicKey,
    recipient.secretKey,
  );
  if (!plaintext) {
    throw new EnvelopeError(
      "cannot_decrypt",
      "The envelope doesn't decrypt with these keys: it was changed on the way, or sealed for another exchange.",
    );
  }

  let contents: unknown;
  try {
    contents = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
  } catch {
    throw new EnvelopeError("bad_record", "The envelope decrypts, but what's inside isn't JSON.");
  }
  const { record: rawRecord, salt: saltHex } = (contents ?? {}) as { record?: unknown; salt?: unknown };
  const salt = typeof saltHex === "string" ? hexToBytes(saltHex) : null;
  if (!salt || salt.length !== SALT_BYTES) {
    throw new EnvelopeError("bad_record", "The envelope decrypts, but it carries no 32-byte salt.");
  }
  let record: TravelRuleRecord;
  try {
    record = parseRecord(rawRecord);
  } catch (error) {
    if (error instanceof RecordFormatError) throw new EnvelopeError("bad_record", error.message);
    throw error;
  }

  const { transfer } = record;
  if (
    transfer.transferId !== envelope.transfer_id ||
    transfer.originatingVasp !== envelope.from_vasp ||
    transfer.beneficiaryVasp !== envelope.to_vasp
  ) {
    throw new EnvelopeError(
      "mismatch",
      "The record inside is for a different transfer or different exchanges than the envelope says.",
    );
  }
  return { record, salt, payloadHash: payloadHash(record, salt) };
}

// --- Helpers -----------------------------------------------------------------

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

function bytesOf(value: unknown): Uint8Array | null {
  return typeof value === "string" ? base64ToBytes(value) : null;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** Whether `value` is a transfer ID: a non-zero u64 in decimal, as the registry and memo IDs take it. */
export function isTransferId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) < 2n ** 64n;
}

/** A Soroban symbol, as registry IDs are: up to 32 of a-z, A-Z, 0-9 and _. */
function isVaspId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_]{1,32}$/.test(value);
}
