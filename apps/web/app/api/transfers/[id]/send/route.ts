// Exchange A sends a transfer's Travel Rule record: seals it for the other
// exchange, posts it to that exchange's endpoint, then commits its salted
// hash on Stellar.

import { respond, transferIdFrom } from "@/lib/server/http";
import { services } from "@/lib/server/services";
import { sendTransfer, transferView } from "@/lib/server/transfers";

export async function POST(_request: Request, context: RouteContext<"/api/transfers/[id]/send">) {
  const { id } = await context.params;
  return respond(async () => transferView(await sendTransfer(services(), transferIdFrom(id))));
}
