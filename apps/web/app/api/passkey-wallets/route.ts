// Creates a passkey wallet: deploys, for a passkey's public key, a contract
// account that only that passkey can sign for. Exchange A pays the fee. The
// same key always gets the same address, so asking again is safe.

import { readJsonObject, respond } from "@/lib/server/http";
import { createPasskeyWallet } from "@/lib/server/withdrawals";
import { services } from "@/lib/server/services";

export async function POST(request: Request) {
  return respond(async () => {
    const body = await readJsonObject(request);
    return createPasskeyWallet(services(), { publicKey: body.publicKey });
  }, 201);
}
