// Passkey wallets: a smart account (a C address) that one WebAuthn passkey
// controls. The contract, contracts/passkey-wallet, stores the passkey's
// P-256 public key, and its __check_auth approves an authorization when the
// passkey signed that authorization's payload.
//
// An on-chain proof (prove_control) from a passkey wallet:
//   1. The exchange builds the wallet's authorization entry, as for any
//      account (buildProveControlEntry).
//   2. The passkey signs passkeyChallenge(preimageXdr): the entry's payload,
//      the same 32 bytes the network hands to __check_auth. The browser
//      passes it to navigator.credentials.get as the challenge.
//   3. passkeyAssertion turns the browser's answer into what the contract
//      checks, and attachPasskeySignature puts it into the kept entry.
//   4. submitProveControl sends the call, and the network runs the wallet's
//      own __check_auth.
//
// Everything here works the same in Node and in the browser.

import {
  Address,
  Keypair,
  Operation,
  StrKey,
  hash,
  nativeToScVal,
  xdr,
  type rpc,
} from "@stellar/stellar-sdk";
import { base64ToBytes, bytesToHex, hexToBytes } from "./encoding.ts";
import { submitTransaction, type SubmittedTransaction } from "./proofs.ts";

/** A WebAuthn assertion, in the shape the wallet contract checks. */
export interface PasskeyAssertion {
  authenticatorData: Uint8Array;
  clientDataJson: Uint8Array;
  /** r and s, 32 bytes each, with s in its low form. */
  signature: Uint8Array;
}

// --- Keys --------------------------------------------------------------------

/** The DER header of a P-256 public key in SubjectPublicKeyInfo form, up to the point. */
const P256_SPKI_HEADER = hexToBytes("3059301306072a8648ce3d020106082a8648ce3d030107034200")!;

// P-256 (secp256r1): the field prime, the curve's b, and the group order.
const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/**
 * The passkey's public key as the wallet stores it (65 bytes: 0x04, x, y),
 * from what WebAuthn's response.getPublicKey() returns. Throws for anything
 * but a P-256 key.
 */
export function passkeyPublicKeyFromSpki(spki: Uint8Array): Uint8Array {
  const header = spki.subarray(0, P256_SPKI_HEADER.length);
  if (spki.length !== P256_SPKI_HEADER.length + 65 || !equalBytes(header, P256_SPKI_HEADER)) {
    throw new TypeError("This isn't a P-256 public key. The passkey must use ES256.");
  }
  const point = spki.slice(P256_SPKI_HEADER.length);
  if (!isP256PublicKey(point)) throw new TypeError("This public key isn't a point on P-256.");
  return point;
}

/** Whether these are 65 bytes of an uncompressed point on P-256: 0x04, then x and y on the curve. */
export function isP256PublicKey(point: Uint8Array): boolean {
  if (point.length !== 65 || point[0] !== 0x04) return false;
  const x = toBigInt(point.subarray(1, 33));
  const y = toBigInt(point.subarray(33));
  if (x >= P || y >= P) return false;
  // y² = x³ - 3x + b (mod p)
  return mod(y * y) === mod(mod(x * x) * x - 3n * x + B);
}

// --- Signatures --------------------------------------------------------------

/**
 * Converts the browser's DER-encoded ECDSA signature (response.signature)
 * into the 64 bytes the wallet checks: r then s, with s in its low form.
 * Throws for anything that isn't a DER signature.
 */
export function rawSignatureFromDer(der: Uint8Array): Uint8Array {
  const fail = (): never => {
    throw new TypeError("This isn't a DER-encoded ECDSA signature.");
  };
  let at = 0;
  const byte = () => (at < der.length ? der[at++]! : fail());
  if (byte() !== 0x30 || byte() !== der.length - 2) fail();
  const integer = () => {
    if (byte() !== 0x02) fail();
    const length = byte();
    if (length < 1 || length > 33 || at + length > der.length) fail();
    let value = der.subarray(at, at + length);
    at += length;
    // A leading zero keeps a high bit from reading as a negative sign.
    if (value.length === 33) value = value[0] === 0 ? value.subarray(1) : fail();
    const padded = new Uint8Array(32);
    padded.set(value, 32 - value.length);
    return padded;
  };
  const r = integer();
  const s = integer();
  if (at !== der.length) fail();
  return lowS(concat(r, s));
}

/**
 * Puts a 64-byte signature's s in its low form. ECDSA accepts s and n - s
 * alike, but Soroban accepts only the lower of the two.
 */
export function lowS(signature: Uint8Array): Uint8Array {
  if (signature.length !== 64) throw new TypeError("signature must be 64 bytes");
  const s = toBigInt(signature.subarray(32));
  if (s === 0n || s >= N) throw new TypeError("This isn't an ECDSA signature: its s is out of range.");
  if (s <= N / 2n) return signature;
  return concat(signature.subarray(0, 32), fromBigInt(N - s));
}

// --- The challenge -------------------------------------------------------------

/** What every assertion's client data starts with, up to the challenge. */
const CLIENT_DATA_START = '{"type":"webauthn.get","challenge":"';

/**
 * What a passkey signs for an authorization entry: SHA-256 of the entry's
 * preimage, which is the payload the network passes to __check_auth.
 */
export function passkeyChallenge(preimageXdr: string): Uint8Array {
  const bytes = base64ToBytes(preimageXdr);
  if (!bytes) throw new TypeError("preimageXdr is not valid base64");
  return Uint8Array.from(hash(bytes));
}

/**
 * Whether the client data is an assertion for this challenge, by the same
 * check the contract makes: its JSON starts with the type and the challenge
 * in base64url. Lets a server give a clear answer before the network does.
 */
export function clientDataMatches(clientDataJson: Uint8Array, challenge: Uint8Array): boolean {
  const expected = new TextEncoder().encode(`${CLIENT_DATA_START}${base64url(challenge)}"`);
  return equalBytes(clientDataJson.subarray(0, expected.length), expected);
}

/** Whether the authenticator data says the user was present (flag bit 0, after the 32-byte RP ID hash). */
export function userWasPresent(authenticatorData: Uint8Array): boolean {
  return authenticatorData.length >= 37 && (authenticatorData[32]! & 0x01) !== 0;
}

/** Bytes in base64url without padding, as WebAuthn writes a challenge. */
export function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// --- Authorization entries -----------------------------------------------------

/** The assertion as the contract's Signature struct: a map with its fields in order. */
export function passkeySignatureScVal(assertion: PasskeyAssertion): xdr.ScVal {
  if (assertion.signature.length !== 64) throw new TypeError("signature must be 64 bytes");
  const field = (name: string, value: Uint8Array) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: nativeToScVal(value, { type: "bytes" }) });
  // Soroban keeps a struct's fields sorted by name.
  return xdr.ScVal.scvMap([
    field("authenticator_data", assertion.authenticatorData),
    field("client_data_json", assertion.clientDataJson),
    field("signature", assertion.signature),
  ]);
}

export interface AttachPasskeySignatureParams {
  /** The unsigned entry, as buildProveControlEntry returned it. */
  entryXdr: string;
  assertion: PasskeyAssertion;
  validUntilLedgerSeq: number;
}

/**
 * Puts a passkey wallet's assertion into its authorization entry. Unlike a
 * normal account's signature, nothing here can check it: the wallet's
 * __check_auth does, when the network runs the call.
 */
export function attachPasskeySignature({
  entryXdr,
  assertion,
  validUntilLedgerSeq,
}: AttachPasskeySignatureParams): xdr.SorobanAuthorizationEntry {
  const bytes = base64ToBytes(entryXdr);
  if (!bytes) throw new TypeError("entryXdr is not valid base64");
  const entry = xdr.SorobanAuthorizationEntry.fromXdr(bytes);
  const { credentials } = entry;
  const current =
    credentials.type === "sorobanCredentialsAddress"
      ? credentials.address
      : credentials.type === "sorobanCredentialsAddressV2"
        ? credentials.addressV2
        : null;
  if (!current) throw new TypeError("The entry has no address to sign for.");

  const signed = new xdr.SorobanAddressCredentials({
    address: current.address,
    nonce: current.nonce,
    signatureExpirationLedger: validUntilLedgerSeq,
    signature: passkeySignatureScVal(assertion),
  });
  return new xdr.SorobanAuthorizationEntry({
    credentials:
      credentials.type === "sorobanCredentialsAddressV2"
        ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(signed)
        : xdr.SorobanCredentials.sorobanCredentialsAddress(signed),
    rootInvocation: entry.rootInvocation,
  });
}

// --- Deploying a wallet ----------------------------------------------------------

/** The salt for a passkey's wallet: SHA-256 of its public key, so one key gets one address per deployer. */
export function passkeyWalletSalt(publicKey: Uint8Array): Uint8Array {
  return Uint8Array.from(hash(publicKey));
}

export interface PasskeyWalletAddressParams {
  /** The account that deploys the wallet and pays for it (G...). */
  deployer: string;
  publicKey: Uint8Array;
  networkPassphrase: string;
}

/** The wallet's C address for this passkey and deployer, known before it's deployed. */
export function passkeyWalletAddress({ deployer, publicKey, networkPassphrase }: PasskeyWalletAddressParams): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(new TextEncoder().encode(networkPassphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(deployer).toScAddress(),
          salt: passkeyWalletSalt(publicKey),
        }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
}

export interface DeployPasskeyWalletParams {
  server: rpc.Server;
  /** The account that deploys the wallet and pays the fee. It gets no say over the wallet. */
  source: Keypair;
  networkPassphrase: string;
  /** The hash of the passkey wallet's code, already on the network. */
  wasmHash: string;
  publicKey: Uint8Array;
}

/** Deploys a passkey wallet for this public key. The constructor stores the key, and only the passkey can sign for the wallet after that. */
export async function deployPasskeyWallet({
  server,
  source,
  networkPassphrase,
  wasmHash,
  publicKey,
}: DeployPasskeyWalletParams): Promise<SubmittedTransaction & { address: string }> {
  if (!isP256PublicKey(publicKey)) throw new TypeError("publicKey must be an uncompressed P-256 point");
  const code = hexToBytes(wasmHash);
  if (!code || code.length !== 32) throw new TypeError("wasmHash must be 32 bytes, hex encoded");
  const operation = Operation.createCustomContract({
    address: Address.fromString(source.publicKey()),
    wasmHash: code,
    salt: passkeyWalletSalt(publicKey),
    constructorArgs: [nativeToScVal(publicKey, { type: "bytes" })],
  });
  const sent = await submitTransaction({ server, source, networkPassphrase, operations: [operation] });
  return { ...sent, address: passkeyWalletAddress({ deployer: source.publicKey(), publicKey, networkPassphrase }) };
}

// --- A passkey in software, for tests and scripts ------------------------------------

export interface SoftwarePasskey {
  publicKey: Uint8Array;
  /** Signs a challenge as a browser and an authenticator would, for the given site. */
  sign(challenge: Uint8Array, origin?: string): Promise<PasskeyAssertion>;
}

/**
 * A P-256 key pair made with WebCrypto that answers like a passkey: the same
 * client data, authenticator data and signature a browser returns. For tests
 * and scripts, such as npm run e2e. A page uses navigator.credentials instead.
 */
export async function createSoftwarePasskey(): Promise<SoftwarePasskey> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
  return {
    publicKey,
    async sign(challenge, origin = "http://localhost:3000") {
      const clientDataJson = new TextEncoder().encode(
        JSON.stringify({ type: "webauthn.get", challenge: base64url(challenge), origin, crossOrigin: false }),
      );
      const rpIdHash = new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(new URL(origin).hostname)),
      );
      // Flags: user present and user verified. Then a signature counter of 1.
      const authenticatorData = concat(rpIdHash, Uint8Array.of(0x05, 0, 0, 0, 1));
      const clientDataHash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientDataJson));
      // WebCrypto hashes the message with SHA-256 and returns r and s, as the wallet expects.
      const signature = new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          keys.privateKey,
          concat(authenticatorData, clientDataHash),
        ),
      );
      return { authenticatorData, clientDataJson, signature: lowS(signature) };
    },
  };
}

// --- Helpers -----------------------------------------------------------------------

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function toBigInt(bytes: Uint8Array): bigint {
  return bytes.length === 0 ? 0n : BigInt(`0x${bytesToHex(bytes)}`);
}

function fromBigInt(value: bigint): Uint8Array {
  return hexToBytes(value.toString(16).padStart(64, "0"))!;
}

function mod(value: bigint): bigint {
  const result = value % P;
  return result < 0n ? result + P : result;
}
