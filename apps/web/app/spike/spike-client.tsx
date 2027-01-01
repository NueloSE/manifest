"use client";

import { useState } from "react";
import { Button } from "@/components/button";
import { CARD, SHEET_TITLE } from "@/components/card";
import { errorText, loadKit } from "@/lib/wallet";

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
      <section className={CARD}>
        <div className="flex flex-col gap-1">
          <h2 className={SHEET_TITLE}>1. Connect a wallet</h2>
          <p className="text-sm text-pretty text-muted-foreground">
            Use a testnet account. Varial is the wallet under test; any wallet in the list works.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={connect}>{address ? "Switch wallet" : "Connect wallet"}</Button>
          {address && <code className="font-mono text-xs break-all text-muted-foreground">{address}</code>}
        </div>
        {connectError && (
          <p role="alert" className="text-sm text-destructive">
            {connectError}
          </p>
        )}
      </section>

      {CHECKS.map(({ id, title, description }, i) => {
        const state = checks[id];
        return (
          <section key={id} className={CARD}>
            <div className="flex flex-col gap-1">
              <h2 className={SHEET_TITLE}>
                {i + 2}. {title}
              </h2>
              <p className="text-sm text-pretty text-muted-foreground">{description}</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                onClick={() => run(id)}
                disabled={!address}
                loading={state.status === "working"}
              >
                {state.status === "working" ? "Waiting for the wallet…" : state.status === "idle" ? "Run" : "Run again"}
              </Button>
              <p aria-live="polite" className="text-sm">
                {state.status === "passed" && <span className="text-success">Passed. {state.detail}</span>}
                {state.status === "failed" && <span className="text-destructive">Failed. {state.detail}</span>}
              </p>
            </div>
          </section>
        );
      })}

      <section className="flex flex-col gap-2 rounded-lg border border-dashed border-input p-5">
        <h2 className="label-caps text-muted-foreground">Results to report back</h2>
        <pre className="font-mono text-xs whitespace-pre-wrap break-all">{summary}</pre>
      </section>
    </div>
  );
}
