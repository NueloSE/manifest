// Pays a withdrawal from Exchange A once its wallet is proved (or needs no
// proof). The payment's memo ID is the transfer ID.

import { respond, transferIdFrom } from "@/lib/server/http";
import { payWithdrawal, publicView, services } from "@/lib/server/withdrawals";

export async function POST(_request: Request, context: RouteContext<"/api/transfers/[id]/pay">) {
  const { id } = await context.params;
  return respond(async () => publicView(await payWithdrawal(services(), transferIdFrom(id))));
}
