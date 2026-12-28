"use client";

import { useState } from "react";

type CheckId = "message" | "legacy" | "v2";
type CheckState =
  | { status: "idle" }
  | { status: "working" }
  | { status: "passed"; detail: string }
  | { status: "failed"; detail: string };

const CHECKS: { id: CheckId; title: string; description: string }[] = [
  {
    id: "message",
    title: "Sign a message (SEP-53)",
    description: "The wallet signs a short text. The server checks the signature.",
  },
  {
    id: "legacy",
    title: "Sign an authorization entry (classic format)",
    description: "The wallet authorizes a prove_control call on a placeholder contract. Nothing is submitted.",
  },
  {
    id: "v2",
    title: "Sign an authorization entry (Protocol 30 format)",
    description: "The same, in the newer CAP-71 format that binds your address into what you sign.",
  },
];

type Kit = (typeof import("@creit.tech/stellar-wallets-kit"))["StellarWalletsKit"];
let kitPromise: Promise<Kit> | null = null;

// The kit touches `window`, so it loads in the browser only, on first use.
function loadKit(networkPassphrase: string): Promise<Kit> {
  kitPromise ??= Promise.all([
    import("@creit.tech/stellar-wallets-kit"),
    import("@creit.tech/stellar-wallets-kit/modules/utils"),
  ]).then(([{ StellarWalletsKit, Networks }, { defaultModules }]) => {
    const network = Object.values(Networks).find((n) => n === networkPassphrase) ?? Networks.TESTNET;
    StellarWalletsKit.init({ modules: defaultModules(), network });
    return StellarWalletsKit;
  });
  return kitPromise;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return String(error);
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(json.error ?? `Request failed (${response.status})`);
  return json;
}

type VerifyResult = { valid: boolean; kind?: string | null; signatureEncoding: string | null };

export function SpikeClient({ networkPassphrase }: { networkPassphrase: string }) {
  const [address, setAddress] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<CheckId, CheckState>>({
    message: { status: "idle" },
    legacy: { status: "idle" },
    v2: { status: "idle" },
  });

  const setCheck = (id: CheckId, state: CheckState) => setChecks((prev) => ({ ...prev, [id]: state }));

  async function connect() {
    setConnectError(null);
    try {
      const kit = await loadKit(networkPassphrase);
      const { address } = await kit.authModal();
      setAddress(address);
    } catch (error) {
      setConnectError(errorText(error));
    }
  }

  async function run(id: CheckId) {
    if (!address) return;
    setCheck(id, { status: "working" });
    try {
      const kit = await loadKit(networkPassphrase);
      let result: VerifyResult;
      if (id === "message") {
        const message = `Manifest wallet test\nAddress: ${address}\nTime: ${new Date().toISOString()}`;
        const { signedMessage } = await kit.signMessage(message, { address, networkPassphrase });
        result = await postJson<VerifyResult>("/api/spike/verify", {
          type: "message",
          address,
          message,
          signature: signedMessage,
        });
      } else {
        const { preimageXdr } = await postJson<{ preimageXdr: string }>("/api/spike/auth-entry", {
          address,
          kind: id,
        });
        const { signedAuthEntry } = await kit.signAuthEntry(preimageXdr, { address, networkPassphrase });
        result = await postJson<VerifyResult>("/api/spike/verify", {
          type: "authEntry",
          address,
          preimageXdr,
          signature: signedAuthEntry,
        });
      }
      const encoding = result.signatureEncoding ?? "unrecognized encoding";
      setCheck(
        id,
        result.valid
          ? { status: "passed", detail: `Signature valid (${encoding}).` }
          : { status: "failed", detail: `The wallet signed, but the signature did not verify (${encoding}).` },
      );
    } catch (error) {
      setCheck(id, { status: "failed", detail: errorText(error) });
    }
  }

  const summary = CHECKS.map(({ id }) => {
    const c = checks[id];
    return `${id}: ${c.status}${"detail" in c ? ` (${c.detail})` : ""}`;
  }).join("\n");

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-lg border border-zinc-200 p-5 dark:border-zinc-800">
        <h2 className="font-medium">1. Connect a wallet</h2>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Use a testnet account. Varial is the wallet under test; any wallet in the list works.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={connect}
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-2 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          >
            {address ? "Switch wallet" : "Connect wallet"}
          </button>
          {address && <code className="break-all text-xs text-zinc-600 dark:text-zinc-400">{address}</code>}
        </div>
        {connectError && (
          <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">
            {connectError}
          </p>
        )}
      </section>

      {CHECKS.map(({ id, title, description }, i) => {
        const state = checks[id];
        return (
          <section key={id} className="rounded-lg border border-zinc-200 p-5 dark:border-zinc-800">
            <h2 className="font-medium">
              {i + 2}. {title}
            </h2>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{description}</p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => run(id)}
                disabled={!address || state.status === "working"}
                className="rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
              >
                {state.status === "working" ? "Waiting for the wallet…" : state.status === "idle" ? "Run" : "Run again"}
              </button>
              <p aria-live="polite" className="text-sm">
                {state.status === "passed" && <span className="text-green-700 dark:text-green-400">Passed. {state.detail}</span>}
                {state.status === "failed" && <span className="text-red-700 dark:text-red-400">Failed. {state.detail}</span>}
              </p>
            </div>
          </section>
        );
      })}

      <section className="rounded-lg bg-zinc-100 p-5 dark:bg-zinc-900">
        <h2 className="text-sm font-medium">Results to report back</h2>
        <pre className="mt-2 whitespace-pre-wrap break-all text-xs text-zinc-700 dark:text-zinc-300">{summary}</pre>
      </section>
    </div>
  );
}
