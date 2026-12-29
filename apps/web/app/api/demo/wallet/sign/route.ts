// The demo wallet: signs a withdrawal's current challenge as Ana, the demo
// customer, so visitors without a Stellar wallet can run story 1. It signs
// only challenges this server issued for withdrawals to Ana's wallet.

import { ApiError, readJsonObject, respond, transferIdFrom } from "@/lib/server/http";
import { demoWalletSign } from "@/lib/server/withdrawals";
import { services } from "@/lib/server/services";

export async function POST(request: Request) {
  return respond(async () => {
    const body = await readJsonObject(request);
    const id = transferIdFrom(body.transferId);
    if (body.method !== "message" && body.method !== "onchain") {
      throw new ApiError(400, "bad_request", 'method must be "message" or "onchain".');
    }
    return demoWalletSign(services(), id, body.method);
  });
}
