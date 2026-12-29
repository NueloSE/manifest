// Submits the on-chain proof: prove_control with the wallet's signed
// authorization entry. Exchange A sends the transaction and pays its fee.

import { readJsonObject, respond, transferIdFrom } from "@/lib/server/http";
import { publicView, submitOnchainProof } from "@/lib/server/withdrawals";
import { services } from "@/lib/server/services";
import { signatureFrom } from "@/lib/server/signature";

export async function POST(request: Request) {
  return respond(async () => {
    const body = await readJsonObject(request);
    const withdrawal = await submitOnchainProof(services(), transferIdFrom(body.transferId), signatureFrom(body.signature));
    return publicView(withdrawal);
  });
}
