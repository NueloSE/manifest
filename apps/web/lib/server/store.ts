// The record store, in two versions behind one interface:
//
//   fileStore   a JSON file under .data/ (git-ignored). The default, so a
//               local run needs no database. Writes go to a temporary file
//               that is renamed over the old one, so a crash never leaves
//               half a file; one lock per file serializes read-modify-write
//               within this process.
//   redisStore  Upstash Redis, for the hosted site, where function instances
//               share no disk. Used when its settings are present. Updates
//               are compare-and-set, so two instances can't overwrite each
//               other.
//
// Each exchange keeps its own collections: Exchange A its withdrawals and
// outgoing transfers, Exchange B its inbox. In the demo they share a store,
// but neither reads the other's records.

import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { Redis } from "@upstash/redis";
import type { InboxEntry, VaspTransfer } from "@/lib/transfer";
import type { Withdrawal } from "@/lib/withdrawal";

export interface Collections {
  /** Exchange A: withdrawals to self-hosted wallets (story 1). */
  withdrawals: Withdrawal;
  /** Exchange A: transfers to other exchanges (story 2). */
  transfers: VaspTransfer;
  /** The receiving exchange: records other exchanges sent, keyed by `inboxKey`. */
  inbox: InboxEntry;
}
export type Collection = keyof Collections;
export const COLLECTIONS: readonly Collection[] = ["withdrawals", "transfers", "inbox"];

export interface Store {
  readonly kind: "file" | "redis";
  get<C extends Collection>(collection: C, id: string): Promise<Collections[C] | null>;
  /** Adds an item; throws StoreConflictError if the ID is taken. */
  create<C extends Collection>(collection: C, id: string, item: Collections[C]): Promise<void>;
  /**
   * Changes an item atomically: `change` gets the current item and returns
   * the new one, or throws to leave it as it is. It may run more than once.
   * Throws StoreNotFoundError if there's no such item.
   */
  update<C extends Collection>(
    collection: C,
    id: string,
    change: (current: Collections[C]) => Collections[C],
  ): Promise<Collections[C]>;
  /** Every item in a collection, in no set order. */
  list<C extends Collection>(collection: C): Promise<Collections[C][]>;
}

export class StoreConflictError extends Error {
  constructor(collection: Collection, id: string) {
    super(`${collection} already has ${id}`);
    this.name = "StoreConflictError";
  }
}

export class StoreNotFoundError extends Error {
  constructor(collection: Collection, id: string) {
    super(`${collection} has no ${id}`);
    this.name = "StoreNotFoundError";
  }
}

/** The inbox key of a record: one per receiving exchange and transfer. */
export function inboxKey(vasp: string, transferId: string): string {
  return `${vasp}:${transferId}`;
}

type Env = Record<string, string | undefined>;

/**
 * Redis when its settings are present (UPSTASH_REDIS_REST_URL and _TOKEN,
 * or KV_REST_API_URL and _TOKEN as the Vercel Marketplace names them),
 * otherwise the file. `namespace` keeps each registry's records apart.
 */
export function getStore(namespace: string, env: Env = process.env): Store {
  const redis = redisFromEnv(env);
  return redis ? redisStore(redis, `manifest:${namespace}`) : fileStore();
}

/** A Redis client when its settings are present, else null. The send queue uses it too. */
export function redisFromEnv(env: Env = process.env): Redis | null {
  // || rather than ??, so an empty line copied from .env.example counts as unset.
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  // Raw strings in and out: the store does its own JSON, so a compare-and-set
  // compares exactly what was read.
  return new Redis({ url, token, automaticDeserialization: false, enableTelemetry: false });
}

// --- The file ----------------------------------------------------------------

type StoreData = { version: 1 } & { [C in Collection]: Record<string, Collections[C]> };

/** One collection of the file's data, typed by its name. */
function table<C extends Collection>(data: StoreData, collection: C): Record<string, Collections[C]> {
  return data[collection] as Record<string, Collections[C]>;
}

/** The store's folder: MANIFEST_DATA_DIR, or .data in the app's folder. */
export function dataDir(): string {
  // Data written at run time, not part of the build: without the comment the
  // bundler traces the whole project into the server output.
  return path.resolve(/*turbopackIgnore: true*/ process.env.MANIFEST_DATA_DIR ?? ".data");
}

export function fileStore(dir = dataDir()): Store {
  const file = path.join(dir, "store.json");

  async function load(): Promise<StoreData> {
    let saved: Partial<StoreData> = {};
    try {
      saved = JSON.parse(await readFile(file, "utf8")) as Partial<StoreData>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    // Files from before story 2 have withdrawals only.
    return {
      version: 1,
      withdrawals: saved.withdrawals ?? {},
      transfers: saved.transfers ?? {},
      inbox: saved.inbox ?? {},
    };
  }

  async function save(data: StoreData): Promise<void> {
    await mkdir(dir, { recursive: true });
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    await rename(temp, file);
  }

  return {
    kind: "file",
    async get(collection, id) {
      return table(await load(), collection)[id] ?? null;
    },
    create(collection, id, item) {
      return withLock(file, async () => {
        const data = await load();
        if (table(data, collection)[id]) throw new StoreConflictError(collection, id);
        table(data, collection)[id] = item;
        await save(data);
      });
    },
    update(collection, id, change) {
      return withLock(file, async () => {
        const data = await load();
        const current = table(data, collection)[id];
        if (!current) throw new StoreNotFoundError(collection, id);
        const next = change(structuredClone(current));
        table(data, collection)[id] = next;
        await save(data);
        return next;
      });
    },
    async list(collection) {
      return Object.values(table(await load(), collection));
    },
  };
}

// Kept on globalThis so every route shares one lock per file, even if the
// bundler loads this module more than once.
const locks: Map<string, Promise<unknown>> = ((globalThis as { __manifestLocks?: Map<string, Promise<unknown>> })
  .__manifestLocks ??= new Map());

function withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  locks.set(
    key,
    run.catch(() => undefined),
  );
  return run;
}

// --- Redis -------------------------------------------------------------------

/** The commands the store uses: Upstash's client has them, and tests can stand in for it. */
export interface RedisLike {
  hget(key: string, field: string): Promise<unknown>;
  hsetnx(key: string, field: string, value: string): Promise<number>;
  hvals(key: string): Promise<unknown[]>;
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
}

/** Sets a hash field to ARGV[3] only if it still holds ARGV[2]; returns 1 if it did. */
export const COMPARE_AND_SET = `
local current = redis.call("HGET", KEYS[1], ARGV[1])
if current == ARGV[2] then
  redis.call("HSET", KEYS[1], ARGV[1], ARGV[3])
  return 1
end
return 0
`;

/** How often an update rereads and retries after another writer got there first. */
const MAX_UPDATE_ATTEMPTS = 8;

/** One hash per collection: `${prefix}:${collection}`, with each item as JSON under its ID. */
export function redisStore(redis: RedisLike, prefix: string): Store {
  const key = (collection: Collection) => `${prefix}:${collection}`;
  const read = async (collection: Collection, id: string): Promise<string | null> => {
    const raw = await redis.hget(key(collection), id);
    return raw === null || raw === undefined ? null : String(raw);
  };

  return {
    kind: "redis",
    async get(collection, id) {
      const raw = await read(collection, id);
      return raw === null ? null : JSON.parse(raw);
    },
    async create(collection, id, item) {
      const added = await redis.hsetnx(key(collection), id, JSON.stringify(item));
      if (Number(added) !== 1) throw new StoreConflictError(collection, id);
    },
    async update(collection, id, change) {
      for (let attempt = 0; attempt < MAX_UPDATE_ATTEMPTS; attempt++) {
        const raw = await read(collection, id);
        if (raw === null) throw new StoreNotFoundError(collection, id);
        const next = change(JSON.parse(raw));
        const swapped = await redis.eval(COMPARE_AND_SET, [key(collection)], [id, raw, JSON.stringify(next)]);
        if (Number(swapped) === 1) return next;
      }
      throw new Error(`${collection} ${id} kept changing under this update; gave up after ${MAX_UPDATE_ATTEMPTS} tries`);
    },
    async list(collection) {
      const values = await redis.hvals(key(collection));
      return values.map((value) => JSON.parse(String(value)));
    },
  };
}
