// Exchange A's transfers to other exchanges (story 2): list them, or start
// one. Starting one finds the other exchange and builds the record.

import { connection } from "next/server";
import { readJsonObject, respond } from "@/lib/server/http";
import { services } from "@/lib/server/services";
import { createTransfer, listTransfers, transferView } from "@/lib/server/transfers";

export async function GET() {
  await connection();
  return respond(async () => (await listTransfers(services())).map(transferView));
}

export async function POST(request: Request) {
  return respond(async () => {
    const body = await readJsonObject(request);
    const transfer = await createTransfer(services(), {
      amount: body.amount,
      originator: body.originator,
      beneficiary: body.beneficiary,
      destination: body.destination,
    });
    return transferView(transfer);
  }, 201);
}
