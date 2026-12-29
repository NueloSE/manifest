// What the pages need to know about this deployment: whether setup has run,
// the registry, Exchange A's account and the demo wallet. Public values only.

import { connection } from "next/server";
import { publicConfig } from "@/lib/server/public-config";

export async function GET() {
  // Read the environment per request, not once at build time.
  await connection();
  return Response.json(publicConfig());
}
