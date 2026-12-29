// Submits the on-chain proof: prove_control with the wallet's signed
// authorization entry. Exchange A sends the transaction and pays its fee.
// A normal account sends its signature; a passkey wallet sends its passkey's
// answer, which the wallet's own contract checks on Stellar.

import { readJsonObject, respond, transferIdFrom } from "@/lib/server/http";
import { publicView, submitOnchainProof } from "@/lib/server/withdrawals";
import { services } from "@/lib/server/services";
import { passkeyAssertionFrom, signatureFrom } from "@/lib/server/signature";

export async function POST(request: Request) {
  return respond(async () => {
    const body = await readJsonObject(request);
    const id = transferIdFrom(body.transferId);
    const signed =
      body.passkey !== undefined
        ? { passkey: passkeyAssertionFrom(body.passkey) }
        : { signature: signatureFrom(body.signature) };
    return publicView(await submitOnchainProof(services(), id, signed));
  });
}
