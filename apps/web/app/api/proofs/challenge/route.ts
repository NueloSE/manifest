// Issues the ownership challenge for a withdrawal: the SEP-53 message and the
// prove_control authorization entry, both tied to the same nonce.

import { ApiError, readJsonObject, respond, transferIdFrom } from "@/lib/server/http";
import { issueChallenge } from "@/lib/server/withdrawals";
import { services } from "@/lib/server/services";

export async function POST(request: Request) {
  return respond(async () => {
    const body = await readJsonObject(request);
    const id = transferIdFrom(body.transferId);
    const kind = body.kind ?? "v2";
    if (kind !== "v2" && kind !== "legacy") throw new ApiError(400, "bad_request", 'kind must be "v2" or "legacy".');
    return issueChallenge(services(), id, kind);
  });
}
