// The send queue: each send from an account waits for the one before it,
// in one process and across instances through Redis, and never blocks a
// send for good when a turn lapses or Redis is away.

import { describe, expect, it, vi } from "vitest";
import {
  RELEASE_TURN,
  localSendQueue,
  redisSendQueue,
  turnKey,
  type RedisLockLike,
} from "@/lib/server/send-queue";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A send that waits until the test lets it land, and says when it started. */
function heldSend<T>(value: T) {
  const landing = deferred<T>();
  const state = { started: false };
  const send = () => {
    state.started = true;
    return landing.promise.then(() => value);
  };
  return { send, state, land: () => landing.resolve(value), fail: (error: unknown) => landing.reject(error) };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Redis strings with NX and PX, as SET and the release script use them. */
function fakeRedis() {
  const values = new Map<string, { value: string; expiresAt: number }>();
  const live = (key: string) => {
    const entry = values.get(key);
    if (entry && entry.expiresAt <= Date.now()) values.delete(key);
    return values.get(key);
  };
  const redis: RedisLockLike & { holder(key: string): string | null; releases: number } = {
    releases: 0,
    async set(key, value, { nx, px }) {
      if (nx && live(key)) return null;
      values.set(key, { value, expiresAt: Date.now() + px });
      return "OK";
    },
    async eval(script, keys, args) {
      expect(script).toBe(RELEASE_TURN);
      redis.releases++;
      if (live(keys[0]!)?.value !== args[0]) return 0;
      values.delete(keys[0]!);
      return 1;
    },
    holder: (key) => live(key)?.value ?? null,
  };
  return redis;
}

describe("the send queue in one process", () => {
  it("sends from one account one at a time", async () => {
    const queue = localSendQueue();
    const first = heldSend("first");
    const second = heldSend("second");
    const firstDone = queue.run("GLOCAL1", first.send);
    const secondDone = queue.run("GLOCAL1", second.send);
    await pause(5);
    expect(first.state.started).toBe(true);
    expect(second.state.started).toBe(false);

    first.land();
    expect(await firstDone).toBe("first");
    await vi.waitFor(() => expect(second.state.started).toBe(true));
    second.land();
    expect(await secondDone).toBe("second");
  });

  it("lets two accounts send at the same time", async () => {
    const queue = localSendQueue();
    const a = heldSend("a");
    const b = heldSend("b");
    const done = [queue.run("GLOCAL2", a.send), queue.run("GLOCAL3", b.send)];
    await pause(5);
    expect(a.state.started && b.state.started).toBe(true);
    a.land();
    b.land();
    expect(await Promise.all(done)).toEqual(["a", "b"]);
  });

  it("doesn't let a failed send hold up the next", async () => {
    const queue = localSendQueue();
    const failing = heldSend("never");
    const next = heldSend("next");
    const failed = queue.run("GLOCAL4", failing.send);
    const after = queue.run("GLOCAL4", next.send);
    failing.fail(new Error("refused"));
    await expect(failed).rejects.toThrow("refused");
    await vi.waitFor(() => expect(next.state.started).toBe(true));
    next.land();
    expect(await after).toBe("next");
  });
});

describe("the send queue through Redis", () => {
  const fast = { pollMs: 4 };

  it("makes a send on another instance wait for the turn, then gives it back", async () => {
    const redis = fakeRedis();
    const one = redisSendQueue(redis, fast);
    const other = redisSendQueue(redis, fast);
    const first = heldSend(1);
    const second = heldSend(2);

    const firstDone = one.run("GREDIS1", first.send);
    await vi.waitFor(() => expect(first.state.started).toBe(true));
    const secondDone = other.run("GREDIS1", second.send);
    await pause(30);
    expect(second.state.started).toBe(false);
    expect(redis.holder(turnKey("GREDIS1"))).not.toBeNull();

    first.land();
    expect(await firstDone).toBe(1);
    await vi.waitFor(() => expect(second.state.started).toBe(true));
    second.land();
    expect(await secondDone).toBe(2);
    expect(redis.holder(turnKey("GREDIS1"))).toBeNull();
  });

  it("gives the turn back when the send fails", async () => {
    const redis = fakeRedis();
    const queue = redisSendQueue(redis, fast);
    await expect(queue.run("GREDIS2", () => Promise.reject(new Error("refused")))).rejects.toThrow("refused");
    expect(redis.holder(turnKey("GREDIS2"))).toBeNull();
    expect(redis.releases).toBe(1);
  });

  it("lets a turn lapse when its holder never gives it back, and doesn't take back a turn that's no longer its own", async () => {
    const redis = fakeRedis();
    const slow = redisSendQueue(redis, { ...fast, holdMs: 40 });
    const next = redisSendQueue(redis, { ...fast, holdMs: 10_000 });
    const stuck = heldSend("slow");
    const after = heldSend("next");

    const stuckDone = slow.run("GREDIS3", stuck.send);
    await vi.waitFor(() => expect(stuck.state.started).toBe(true));
    const afterDone = next.run("GREDIS3", after.send);
    // The slow send's turn lapses after 40 ms, so the next one goes.
    await vi.waitFor(() => expect(after.state.started).toBe(true));
    const nextToken = redis.holder(turnKey("GREDIS3"));
    expect(nextToken).not.toBeNull();

    stuck.land();
    await stuckDone;
    expect(redis.holder(turnKey("GREDIS3"))).toBe(nextToken);
    after.land();
    await afterDone;
    expect(redis.holder(turnKey("GREDIS3"))).toBeNull();
  });

  it("goes ahead without its turn after waiting waitMs", async () => {
    const redis = fakeRedis();
    await redis.set(turnKey("GREDIS4"), "someone else", { nx: true, px: 60_000 });
    const queue = redisSendQueue(redis, { ...fast, waitMs: 30 });
    const started = Date.now();
    expect(await queue.run("GREDIS4", async () => "sent anyway")).toBe("sent anyway");
    expect(Date.now() - started).toBeGreaterThanOrEqual(30);
    // It never had the turn, so it leaves the other holder's alone.
    expect(redis.holder(turnKey("GREDIS4"))).toBe("someone else");
    expect(redis.releases).toBe(0);
  });

  it("goes ahead when Redis can't be reached", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const redis: RedisLockLike = {
      set: () => Promise.reject(new Error("connection refused")),
      eval: vi.fn(),
    };
    expect(await redisSendQueue(redis, fast).run("GREDIS5", async () => "sent")).toBe("sent");
    expect(redis.eval).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
