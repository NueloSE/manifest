"use client";

// "Re-check against Stellar": runs lib/recheck.ts in the browser, so the
// answers come from Stellar testnet itself rather than from this app.

import { Check, CircleHelp, X, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Alert } from "@/components/alert";
import { Button } from "@/components/button";
import { CARD } from "@/components/card";
import { TxLink } from "@/components/tx-link";
import type { Check as CheckResult, CheckStatus } from "@/lib/recheck";
import type { BrowserRecheckConfig } from "@/lib/recheck-browser";
import type { RecheckSubject } from "@/lib/timeline";

type Run =
  | { phase: "idle" }
  | { phase: "running"; previous: CheckResult[] | null }
  | { phase: "done"; checks: CheckResult[]; at: Date }
  | { phase: "failed"; message: string };

// Each result pairs its color with an icon and a word, so it never depends on color alone.
const RESULTS: Record<CheckStatus, { label: string; className: string; Icon: LucideIcon }> = {
  pass: { label: "Passed", className: "border-success bg-success text-background", Icon: Check },
  fail: { label: "Didn't pass", className: "border-destructive bg-destructive text-background", Icon: X },
  unknown: { label: "Couldn't check", className: "border-dashed border-input bg-card text-muted-foreground", Icon: CircleHelp },
};

export function Recheck({ subject, config }: { subject: RecheckSubject; config: BrowserRecheckConfig }) {
  const [run, setRun] = useState<Run>({ phase: "idle" });
  const running = run.phase === "running";

  async function start() {
    setRun((current) => ({ phase: "running", previous: current.phase === "done" ? current.checks : null }));
    try {
      // Loaded on demand: the Stellar SDK is large, and only this button needs it.
      const { recheck } = await import("@/lib/recheck-browser");
      setRun({ phase: "done", checks: await recheck(subject, config), at: new Date() });
    } catch (error) {
      setRun({ phase: "failed", message: error instanceof Error ? error.message : String(error) });
    }
  }

  const checks = run.phase === "done" ? run.checks : run.phase === "running" ? run.previous : null;
  return (
    <section aria-labelledby="recheck-heading" className={CARD}>
      <div className="flex flex-col gap-2">
        <h2 id="recheck-heading" className="font-display text-2xl leading-tight text-balance">
          Re-check against Stellar
        </h2>
        <p className="text-sm text-pretty text-muted-foreground">
          Your browser asks Stellar testnet directly, not this app: the registry contract through Stellar RPC (
          {host(config.rpcUrl)}), and each transaction through RPC or Horizon ({host(config.horizonUrl)}). It
          recomputes the hashes and checks the signatures itself.
        </p>
      </div>

      <div>
        <Button onClick={start} loading={running} variant={run.phase === "idle" ? "primary" : "secondary"}>
          {running ? "Asking Stellar…" : run.phase === "idle" ? "Re-check against Stellar" : "Check again"}
        </Button>
      </div>

      <p role="status" className="text-sm font-medium empty:hidden">
        {summary(run)}
      </p>
      {run.phase === "failed" && (
        <Alert title="The re-check couldn't run">
          {run.message} Check your connection, then try again.
        </Alert>
      )}
      {checks && (
        <ul
          aria-label="Results"
          className={`flex flex-col gap-4 transition-opacity motion-reduce:transition-none ${running ? "opacity-60" : ""}`}
        >
          {checks.map((check) => (
            <CheckItem key={check.key} check={check} />
          ))}
        </ul>
      )}
    </section>
  );
}

function CheckItem({ check }: { check: CheckResult }) {
  const { label, className, Icon } = RESULTS[check.status];
  return (
    <li className="flex gap-3">
      <span
        aria-hidden
        className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-sm border-[1.5px] ${className}`}
      >
        <Icon strokeWidth={check.status === "unknown" ? 2 : 2.75} className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 pt-1">
        <p className="text-sm font-medium text-pretty">
          <span className="sr-only">{label}: </span>
          {check.title}
        </p>
        <p className="text-sm text-pretty break-words text-muted-foreground">{check.detail}</p>
        {check.tx && (
          <p>
            <TxLink hash={check.tx}>View the transaction</TxLink>
          </p>
        )}
      </div>
    </li>
  );
}

function summary(run: Run): string {
  if (run.phase !== "done") return "";
  const count = (status: CheckStatus) => run.checks.filter((check) => check.status === status).length;
  const [passed, failed, unknown] = [count("pass"), count("fail"), count("unknown")];
  const total = run.checks.length;
  const at = run.at.toLocaleTimeString();
  if (failed > 0) return `${failed} of ${total} checks didn't pass (checked at ${at}).`;
  if (unknown > 0) return `${passed} of ${total} checks passed; ${unknown} couldn't be checked. Try again in a moment.`;
  return `All ${total} checks passed (checked at ${at}).`;
}

function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
