// What the routes' work needs: the settings, the store, Stellar, the other
// exchanges and the clock. Route tests replace the chain and peers modules
// with stand-ins.

import "server-only";
import { getChain, type Chain } from "./chain";
import { serverConfig, type ServerConfig } from "./config";
import { ApiError } from "./http";
import { getPeers, type Peers } from "./peers";
import { getStore, type Store } from "./store";

export interface Services {
  config: ServerConfig;
  store: Store;
  chain: Chain;
  peers: Peers;
  now: () => Date;
}

export function services(): Services {
  const config = serverConfig();
  return {
    config,
    store: getStore(config.registryId),
    chain: getChain(config),
    peers: getPeers(config),
    now: () => new Date(),
  };
}

/** A step marked in flight for longer than this is taken to have died with its process. */
export const BUSY_TIMEOUT_MS = 2 * 60 * 1000;

/** Throws while another request has the same step on its way to Stellar, so a second click can't send it twice. */
export function assertNotBusy(busy: { since: string } | undefined, now: Date): void {
  if (busy && now.getTime() - Date.parse(busy.since) < BUSY_TIMEOUT_MS) {
    throw new ApiError(409, "in_progress", "This step is already on its way to Stellar. Wait a moment, then refresh.");
  }
}

/** A random transfer ID: a non-zero u64 in decimal. Withdrawals and transfers share the space. */
export function randomTransferId(): string {
  const [value] = crypto.getRandomValues(new BigUint64Array(1));
  return value ? value.toString() : randomTransferId();
}
