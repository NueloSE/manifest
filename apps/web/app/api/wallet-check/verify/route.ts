// Checks a signature from the wallet signing test (/wallet-check): either a SEP-53
// signed message or a signed authorization preimage.

import { decodeSignature, verifyAuthEntrySignature, verifySep53Message } from "@manifest/sdk";

const MAX_MESSAGE = 1_000;
const MAX_PREIMAGE = 4_000;
const MAX_SIGNATURE = 200;

type VerifyRequest =
  | { type: "message"; address: string; message: string; signature: string }
  | { type: "authEntry"; address: string; preimageXdr: string; signature: string };

function parse(body: unknown): VerifyRequest | string {
  if (typeof body !== "object" || body === null) return "Send a JSON object.";
  const b = body as Record<string, unknown>;
  if (typeof b.address !== "string") return "address is required.";
  if (typeof b.signature !== "string" || b.signature.length > MAX_SIGNATURE) return "signature is required.";
  if (b.type === "message") {
    if (typeof b.message !== "string" || b.message.length > MAX_MESSAGE) return "message is required.";
    return { type: "message", address: b.address, message: b.message, signature: b.signature };
  }
  if (b.type === "authEntry") {
    if (typeof b.preimageXdr !== "string" || b.preimageXdr.length > MAX_PREIMAGE) return "preimageXdr is required.";
    return { type: "authEntry", address: b.address, preimageXdr: b.preimageXdr, signature: b.signature };
  }
  return 'type must be "message" or "authEntry".';
}

export async function POST(request: Request) {
  const parsed = parse(await request.json().catch(() => null));
  if (typeof parsed === "string") return Response.json({ error: parsed }, { status: 400 });

  const signatureEncoding = decodeSignature(parsed.signature)?.encoding ?? null;

  if (parsed.type === "message") {
    const valid = verifySep53Message(parsed);
    return Response.json({ valid, signatureEncoding });
  }

  const kind = verifyAuthEntrySignature(parsed);
  return Response.json({ valid: kind !== null, kind, signatureEncoding });
}
