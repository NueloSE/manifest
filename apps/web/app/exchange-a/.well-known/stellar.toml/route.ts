// Exchange A's stellar.toml: its home domain in the registry is this site
// plus /exchange-a, so this is where other exchanges look.

import { stellarTomlResponse } from "@/lib/server/toml";

export function GET(request: Request) {
  return stellarTomlResponse(request, "exchange_a");
}
