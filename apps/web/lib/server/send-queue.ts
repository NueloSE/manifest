// Takes turns sending from one Stellar account. Stellar keeps one pending
// transaction per account, so when two requests send from Exchange A at
// once, the second is refused (TRY_AGAIN_LATER) and has to wait and resend.
// Here each send waits for the one before it to land instead:
//
//   on the hosted site  a lock in Redis, shared by every function instance
//   locally             a queue in this process
//
// Nothing depends on it for correctness: submitTransaction still resends
// after a clash. So when the lock can't be had in time, or Redis can't be
// reached, the send goes ahead without its turn.

import "server-only";
import { redisFromEnv } from "./store";

export interface SendQueue {
  /** Runs `send` once no other request is sending from `account`, and keeps the turn until it settles. */
  run<T>(account: string, send: () => Promise<T>): Promise<T>;
}

export interface SendQueueTimings {
  /** How long a turn lasts if its holder never gives it back, as when its process dies. */
  holdMs: number;
  /** How long a send waits for its turn before it goes ahead anyway. */
  waitMs: number;
  /** The average pause between asks for the turn; each pause is random around it. */
  pollMs: number;
}

/**
 * A send usually lands within one or two ledgers (5 to 10 seconds). A turn
 * held past holdMs lapses; the clash handling covers the rare send that slow.
 */
export const SEND_QUEUE_TIMINGS: SendQueueTimings = { holdMs: 60_000, waitMs: 60_000, pollMs: 400 };

type Env = Record<string, string | undefined>;

/** Redis when the store uses it, otherwise this process's queue. */
export function getSendQueue(env: Env = process.env): SendQueue {
  const redis = redisFromEnv(env);
  return redis ? redisSendQueue(redis) : localSendQueue();
}

// --- In this process -----------------------------------------------------------

// Kept on globalThis so every route shares one queue per account, even if
// the bundler loads this module more than once.
const tails: Map<string, Promise<unknown>> = ((globalThis as { __manifestSendTails?: Map<string, Promise<unknown>> })
  .__manifestSendTails ??= new Map());

/** One queue per account, for a single process such as `next dev`. */
export function localSendQueue(): SendQueue {
  return {
    run(account, send) {
      const previous = tails.get(account) ?? Promise.resolve();
      const turn = previous.then(send, send);
      tails.set(
        account,
        turn.catch(() => undefined),
      );
      return turn;
    },
  };
}

// --- Redis -------------------------------------------------------------------

/** The commands the lock uses: Upstash's client has them, and tests can stand in for it. */
export interface RedisLockLike {
  set(key: string, value: string, options: { nx: true; px: number }): Promise<unknown>;
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
}

/** Gives the turn back only if it's still this request's: a lapsed turn may be someone else's now. */
export const RELEASE_TURN = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

/** The lock's key: one per account, whichever registry the app uses. */
export function turnKey(account: string): string {
  return `manifest:sending:${account}`;
}

export function redisSendQueue(redis: RedisLockLike, timings: Partial<SendQueueTimings> = {}): SendQueue {
  const { holdMs, waitMs, pollMs } = { ...SEND_QUEUE_TIMINGS, ...timings };

  /** Waits for the turn; resolves with its token, or null when the send goes without one. */
  async function takeTurn(key: string): Promise<string | null> {
    const token = crypto.randomUUID();
    const deadline = Date.now() + waitMs;
    for (;;) {
      try {
        if ((await redis.set(key, token, { nx: true, px: holdMs })) === "OK") return token;
      } catch (error) {
        console.warn("The send queue couldn't reach Redis, so this send goes without its turn:", error);
        return null;
      }
      if (Date.now() >= deadline) return null;
      await sleep(pollMs / 2 + Math.random() * pollMs);
    }
  }

  return {
    async run(account, send) {
      const key = turnKey(account);
      const token = await takeTurn(key);
      try {
        return await send();
      } finally {
        if (token) {
          await redis.eval(RELEASE_TURN, [key], [token]).catch((error: unknown) => {
            console.warn("The send queue couldn't give its turn back; it lapses on its own:", error);
          });
        }
      }
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
