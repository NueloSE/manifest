// Pays a transfer from Exchange A, with the transfer ID as memo ID: a
// withdrawal once its wallet is proved (or needs no proof), or a transfer to
// another exchange once that exchange accepts it on Stellar.

import { respond, transferIdFrom } from "@/lib/server/http";
import { services } from "@/lib/server/services";
import { payTransfer, transferView } from "@/lib/server/transfers";
import { payWithdrawal, publicView } from "@/lib/server/withdrawals";

export async function POST(_request: Request, context: RouteContext<"/api/transfers/[id]/pay">) {
  const { id } = await context.params;
  return respond(async () => {
    const s = services();
    const transferId = transferIdFrom(id);
    if (await s.store.get("transfers", transferId)) return transferView(await payTransfer(s, transferId));
    return publicView(await payWithdrawal(s, transferId));
  });
}
