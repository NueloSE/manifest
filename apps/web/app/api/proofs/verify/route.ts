// Checks a signed-message proof (SEP-53) against the withdrawal's challenge.

import { readJsonObject, respond, transferIdFrom } from "@/lib/server/http";
import { publicView, services, verifyMessageProof } from "@/lib/server/withdrawals";
import { signatureFrom } from "@/lib/server/signature";

export async function POST(request: Request) {
  return respond(async () => {
    const body = await readJsonObject(request);
    const withdrawal = await verifyMessageProof(services(), transferIdFrom(body.transferId), signatureFrom(body.signature));
    return publicView(withdrawal);
  });
}
