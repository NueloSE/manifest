// A transfer's current state, for the pages that follow it: a withdrawal to
// a self-hosted wallet (story 1) or a transfer to another exchange (story 2).

import { ApiError, respond, transferIdFrom } from "@/lib/server/http";
import { services } from "@/lib/server/services";
import { refreshTransfer, transferView } from "@/lib/server/transfers";
import { publicView } from "@/lib/server/withdrawals";

export async function GET(_request: Request, context: RouteContext<"/api/transfers/[id]">) {
  const { id } = await context.params;
  return respond(async () => {
    const s = services();
    const transferId = transferIdFrom(id);
    const withdrawal = await s.store.get("withdrawals", transferId);
    if (withdrawal) return publicView(withdrawal);
    const transfer = await s.store.get("transfers", transferId);
    if (transfer) return transferView(await refreshTransfer(s, transfer));
    throw new ApiError(404, "not_found", `There is no transfer ${transferId}.`);
  });
}
