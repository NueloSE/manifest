// The record store: a JSON file under .data/ (git-ignored), so a local run
// needs no database. Writes go to a temporary file that is then renamed over
// the old one, so a crash never leaves half a file. One lock per file
// serializes read-modify-write within this process.

import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Withdrawal } from "@/lib/withdrawal";

interface StoreData {
  version: 1;
  withdrawals: Record<string, Withdrawal>;
}

export interface Store {
  getWithdrawal(id: string): Promise<Withdrawal | null>;
  /** Adds a withdrawal; throws if its ID is taken. */
  createWithdrawal(withdrawal: Withdrawal): Promise<void>;
  /**
   * Changes a withdrawal under the lock: `change` gets the current record and
   * returns the new one, or throws to leave it as it is.
   */
  updateWithdrawal(id: string, change: (current: Withdrawal) => Withdrawal): Promise<Withdrawal>;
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
    try {
      return JSON.parse(await readFile(file, "utf8")) as StoreData;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, withdrawals: {} };
      throw error;
    }
  }

  async function save(data: StoreData): Promise<void> {
    await mkdir(dir, { recursive: true });
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    await rename(temp, file);
  }

  return {
    async getWithdrawal(id) {
      return (await load()).withdrawals[id] ?? null;
    },
    createWithdrawal(withdrawal) {
      return withLock(file, async () => {
        const data = await load();
        if (data.withdrawals[withdrawal.id]) throw new Error(`Withdrawal ${withdrawal.id} already exists`);
        data.withdrawals[withdrawal.id] = withdrawal;
        await save(data);
      });
    },
    updateWithdrawal(id, change) {
      return withLock(file, async () => {
        const data = await load();
        const current = data.withdrawals[id];
        if (!current) throw new Error(`No withdrawal ${id}`);
        const next = change(structuredClone(current));
        data.withdrawals[id] = next;
        await save(data);
        return next;
      });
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
