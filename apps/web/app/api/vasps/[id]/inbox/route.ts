// An exchange's Travel Rule endpoint, as its stellar.toml publishes it.
// POST: another exchange delivers an envelope, or says which transaction
// paid a transfer. GET: the records received, for the exchange's console.

import { connection } from "next/server";
import { respond, vaspIdFrom } from "@/lib/server/http";
import { listInbox, receiveAtInbox } from "@/lib/server/inbox";
import { services } from "@/lib/server/services";

export async function GET(_request: Request, context: RouteContext<"/api/vasps/[id]/inbox">) {
  await connection();
  const { id } = await context.params;
  return respond(async () => listInbox(services(), vaspIdFrom(id)));
}

export async function POST(request: Request, context: RouteContext<"/api/vasps/[id]/inbox">) {
  const { id } = await context.params;
  return respond(async () => {
    const body: unknown = await request.json().catch(() => null);
    return receiveAtInbox(services(), vaspIdFrom(id), body);
  }, 201);
}
