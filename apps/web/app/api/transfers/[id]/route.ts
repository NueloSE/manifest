// A transfer's current state, for the pages that follow it.

import { respond, transferIdFrom } from "@/lib/server/http";
import { getWithdrawal, publicView, services } from "@/lib/server/withdrawals";

export async function GET(_request: Request, context: RouteContext<"/api/transfers/[id]">) {
  const { id } = await context.params;
  return respond(async () => publicView(await getWithdrawal(services(), transferIdFrom(id))));
}
