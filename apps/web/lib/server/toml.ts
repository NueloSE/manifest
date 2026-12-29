// Each demo exchange's stellar.toml (SEP-1), with the two Travel Rule fields
// Manifest proposes. The endpoint is built from the address the toml was
// asked for, so the same code serves localhost and the hosted site.

import "server-only";
import { connection } from "next/server";
import { DEMO_EXCHANGES, travelRuleToml } from "@manifest/sdk";
import { SetupNeededError, exchangeById, serverConfig } from "./config";

const HEADERS = {
  "content-type": "text/plain; charset=utf-8",
  // SEP-1 asks for this, so wallets and other sites can read the file.
  "access-control-allow-origin": "*",
  "cache-control": "no-store",
};

export async function stellarTomlResponse(request: Request, vaspId: string): Promise<Response> {
  await connection();
  let config;
  try {
    config = serverConfig();
  } catch (error) {
    if (error instanceof SetupNeededError) {
      return new Response("# This exchange isn't set up yet. Run `npm run setup`.\n", { status: 503, headers: HEADERS });
    }
    throw error;
  }
  const exchange = exchangeById(config, vaspId);
  const identity = DEMO_EXCHANGES[vaspId];
  if (!exchange || !identity) return new Response("# No such exchange.\n", { status: 404, headers: HEADERS });

  const origin = new URL(request.url).origin;
  const body = travelRuleToml({
    networkPassphrase: config.networkPassphrase,
    accounts: [exchange.keypair.publicKey()],
    endpoint: `${origin}/api/vasps/${vaspId}/inbox`,
    encryptionKey: exchange.box.publicKey,
    orgName: identity.legalName,
    orgUrl: `${origin}/${vaspId.replace("_", "-")}`,
    orgDescription: `A demo exchange in ${identity.city} for Manifest, on Stellar testnet. Its customers are made up.`,
  });
  return new Response(body, { headers: HEADERS });
}
