// Both versions of the record store against the same expectations: the JSON
// file, and Redis through a stand-in that runs the store's compare-and-set
// the way Redis would.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPARE_AND_SET,
  StoreConflictError,
  StoreNotFoundError,
  fileStore,
  getStore,
  redisStore,
  type RedisLike,
  type Store,
} from "@/lib/server/store";
import type { Withdrawal } from "@/lib/withdrawal";

function withdrawal(id: string, amount = "1500.00"): Withdrawal {
  return {
    id,
    exchange: "exchange_a",
    createdAt: "2026-12-29T10:00:00.000Z",
    amount,
    currency: "EUR",
    destination: "GD5QEXAMPLE",
    proofRequired: true,
    status: "waiting_for_proof",
    payout: { asset: "DEMOEUR", amount: "1500.0000000", createsAccount: false },
  };
}

/** Redis hashes in memory. `beforeNextEval` lets a test slip in another writer's change. */
function fakeRedis() {
  const hashes = new Map<string, Map<string, string>>();
  const hash = (key: string) => hashes.get(key) ?? hashes.set(key, new Map()).get(key)!;
  let beforeNextEval: (() => void) | null = null;
  const redis: RedisLike & { interfere(change: () => void): void } = {
    interfere(change) {
      beforeNextEval = change;
    },
    async hget(key, field) {
      return hash(key).get(field) ?? null;
    },
    async hsetnx(key, field, value) {
      if (hash(key).has(field)) return 0;
      hash(key).set(field, value);
      return 1;
    },
    async hvals(key) {
      return [...hash(key).values()];
    },
    async eval(script, keys, args) {
      expect(script).toBe(COMPARE_AND_SET);
      const change = beforeNextEval;
      beforeNextEval = null;
      change?.();
      const [field, expected, next] = args as [string, string, string];
      const target = hash(keys[0]!);
      if (target.get(field) !== expected) return 0;
      target.set(field, next);
      return 1;
    },
  };
  return { redis, hashes };
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const versions: [string, () => Store][] = [
  [
    "file",
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), "manifest-store-"));
      dirs.push(dir);
      return fileStore(dir);
    },
  ],
  ["redis", () => redisStore(fakeRedis().redis, "manifest:test")],
];

describe.each(versions)("%s store", (_name, makeStore) => {
  it("creates, reads and lists items in their own collections", async () => {
    const store = makeStore();
    expect(await store.get("withdrawals", "1")).toBeNull();
    await store.create("withdrawals", "1", withdrawal("1"));
    await store.create("withdrawals", "2", withdrawal("2"));
    expect(await store.get("withdrawals", "1")).toEqual(withdrawal("1"));
    expect((await store.list("withdrawals")).map((w) => w.id).sort()).toEqual(["1", "2"]);
    expect(await store.list("transfers")).toEqual([]);
    expect(await store.get("transfers", "1")).toBeNull();
  });

  it("refuses to create an ID twice", async () => {
    const store = makeStore();
    await store.create("withdrawals", "1", withdrawal("1"));
    await expect(store.create("withdrawals", "1", withdrawal("1", "9.99"))).rejects.toBeInstanceOf(StoreConflictError);
    expect((await store.get("withdrawals", "1"))?.amount).toBe("1500.00");
  });

  it("updates an item and leaves it alone when the change throws", async () => {
    const store = makeStore();
    await store.create("withdrawals", "1", withdrawal("1"));
    const updated = await store.update("withdrawals", "1", (current) => ({ ...current, status: "proved" }));
    expect(updated.status).toBe("proved");
    expect((await store.get("withdrawals", "1"))?.status).toBe("proved");
    await expect(
      store.update("withdrawals", "1", () => {
        throw new Error("not now");
      }),
    ).rejects.toThrow("not now");
    expect((await store.get("withdrawals", "1"))?.status).toBe("proved");
    await expect(store.update("withdrawals", "nope", (c) => c)).rejects.toBeInstanceOf(StoreNotFoundError);
  });
});

describe("redis store", () => {
  it("keeps one hash per collection under its prefix, as JSON", async () => {
    const { redis, hashes } = fakeRedis();
    await redisStore(redis, "manifest:CREG").create("withdrawals", "1", withdrawal("1"));
    expect([...hashes.keys()]).toEqual(["manifest:CREG:withdrawals"]);
    expect(JSON.parse(hashes.get("manifest:CREG:withdrawals")!.get("1")!)).toEqual(withdrawal("1"));
  });

  it("rereads and reapplies a change when another writer got there first", async () => {
    const { redis, hashes } = fakeRedis();
    const store = redisStore(redis, "manifest:test");
    await store.create("withdrawals", "1", withdrawal("1"));
    // Another instance marks it proved between this update's read and its write.
    redis.interfere(() => {
      hashes.get("manifest:test:withdrawals")!.set("1", JSON.stringify({ ...withdrawal("1"), status: "proved" }));
    });
    const seen: string[] = [];
    const updated = await store.update("withdrawals", "1", (current) => {
      seen.push(current.status);
      return { ...current, busy: { kind: "paying", since: "2026-12-29T10:00:01.000Z" } };
    });
    // The second try saw the other writer's change, and kept it.
    expect(seen).toEqual(["waiting_for_proof", "proved"]);
    expect(updated.status).toBe("proved");
    expect(updated.busy?.kind).toBe("paying");
    expect(JSON.parse(hashes.get("manifest:test:withdrawals")!.get("1")!)).toEqual(updated);
  });

  it("gives up after repeated conflicts instead of looping forever", async () => {
    const { redis } = fakeRedis();
    const store = redisStore(redis, "manifest:test");
    await store.create("withdrawals", "1", withdrawal("1"));
    let n = 0;
    const alwaysConflicting: RedisLike = { ...redis, eval: async () => (n++, 0) };
    await expect(redisStore(alwaysConflicting, "manifest:test").update("withdrawals", "1", (c) => c)).rejects.toThrow(
      /gave up after 8 tries/,
    );
    expect(n).toBe(8);
  });
});

describe("getStore", () => {
  it("picks Redis when its settings are present, in either naming", () => {
    expect(getStore("CREG", {}).kind).toBe("file");
    expect(getStore("CREG", { KV_REST_API_URL: "https://example.upstash.io", KV_REST_API_TOKEN: "t" }).kind).toBe("redis");
    expect(
      getStore("CREG", { UPSTASH_REDIS_REST_URL: "https://example.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" }).kind,
    ).toBe("redis");
    expect(getStore("CREG", { KV_REST_API_URL: "https://example.upstash.io" }).kind).toBe("file");
  });

  it("treats empty settings, as copied from .env.example, as unset", () => {
    const empty = { UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "" };
    expect(getStore("CREG", empty).kind).toBe("file");
    expect(
      getStore("CREG", { ...empty, KV_REST_API_URL: "https://example.upstash.io", KV_REST_API_TOKEN: "t" }).kind,
    ).toBe("redis");
  });
});
