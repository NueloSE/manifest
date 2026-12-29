// Starts a withdrawal from Exchange A: checks that the wallet is self-hosted
// and whether the amount needs a proof of ownership.

import { readJsonObject, respond } from "@/lib/server/http";
import { createWithdrawal, publicView } from "@/lib/server/withdrawals";
import { services } from "@/lib/server/services";

export async function POST(request: Request) {
  return respond(async () => {
    const body = await readJsonObject(request);
    const withdrawal = await createWithdrawal(services(), { amount: body.amount, destination: body.destination });
    return publicView(withdrawal);
  }, 201);
}
