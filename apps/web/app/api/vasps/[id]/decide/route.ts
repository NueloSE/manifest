// The receiving exchange accepts or rejects a transfer on Stellar, after
// checking the record it received against the committed hash.

import { readJsonObject, respond, vaspIdFrom } from "@/lib/server/http";
import { decide } from "@/lib/server/inbox";
import { services } from "@/lib/server/services";

export async function POST(request: Request, context: RouteContext<"/api/vasps/[id]/decide">) {
  const { id } = await context.params;
  return respond(async () => {
    const body = await readJsonObject(request);
    return decide(services(), vaspIdFrom(id), body.transferId, body.accept);
  });
}
