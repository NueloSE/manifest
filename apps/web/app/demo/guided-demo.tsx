"use client";

// The guided demo: one button runs both stories through this app's API, with
// the demo accounts signing, so a visitor needs no wallet. Each step waits
// for its answer, and a step that sends a transaction waits for it to land
// on Stellar, before the next one starts. A failed step can be tried again
// without starting over.

import { useEffect, useRef, useState, type RefObject } from "react";
import { Alert } from "@/components/alert";
import { Button } from "@/components/button";
import { CARD } from "@/components/card";
import { Step, StepList, type StepState } from "@/components/steps";
import { TextLink } from "@/components/text-link";
import { TxRef } from "@/components/tx-link";
import { RequestError, getJson, postJson } from "@/lib/api";
import { formatAssetAmount } from "@/lib/format";
import type { ReadyConfig } from "@/lib/public-config";
import type { InboxView, VaspTransfer } from "@/lib/transfer";
import { STATUS_LABELS, type IssuedChallenge, type Withdrawal } from "@/lib/withdrawal";

/** What the steps learn and hand on to the next ones. */
interface Context {
  withdrawal?: Withdrawal;
  challenge?: IssuedChallenge;
  signature?: string;
  transfer?: VaspTransfer;
}

interface Outcome {
  note: string;
  tx?: { hash: string; label: string };
}

interface DemoStep {
  key: string;
  story: 1 | 2;
  /** The title before and while it runs, then once it's done. */
  todo: string;
  done: string;
  /** Whether it waits for a transaction, which takes about 5 seconds. */
  onChain: boolean;
  run: (ctx: Context, config: ReadyConfig) => Promise<Outcome>;
  /** The step a retry starts from after this error code, when it isn't this one. */
  restartFrom?: (code: string) => string | null;
}

const STEPS: readonly DemoStep[] = [
  {
    key: "withdraw",
    story: 1,
    todo: "Ana asks to withdraw €1,500 to her own wallet",
    done: "Ana asked to withdraw €1,500 to her own wallet",
    onChain: false,
    async run(ctx, config) {
      const withdrawal = await postJson<Withdrawal>("/api/withdrawals", {
        amount: "1500",
        destination: config.demoWallet!.address,
      });
      ctx.withdrawal = withdrawal;
      if (withdrawal.status !== "waiting_for_proof") {
        throw new Error(`Exchange A should have asked for a proof, but the withdrawal says "${STATUS_LABELS[withdrawal.status]}".`);
      }
      return {
        note: "The registry links no exchange to her wallet, so it's self-hosted. Above €1,000, Exchange A needs proof that it's hers.",
      };
    },
  },
  {
    key: "challenge",
    story: 1,
    todo: "Exchange A issues a challenge",
    done: "Exchange A issued a challenge",
    onChain: false,
    async run(ctx) {
      ctx.challenge = await postJson<IssuedChallenge>("/api/proofs/challenge", { transferId: ctx.withdrawal!.id });
      return { note: "It names this withdrawal, the wallet and the amount, and expires in 10 minutes." };
    },
  },
  {
    key: "sign",
    story: 1,
    todo: "Ana's wallet signs it",
    done: "Ana's wallet signed it",
    onChain: false,
    async run(ctx) {
      const { signature } = await postJson<{ address: string; signature: string }>("/api/demo/wallet/sign", {
        transferId: ctx.withdrawal!.id,
        method: "onchain",
      });
      ctx.signature = signature;
      return {
        note: "The demo wallet signed the authorization for the registry's prove_control call. With your own wallet, this is one approval.",
      };
    },
  },
  {
    key: "prove",
    story: 1,
    todo: "The proof goes on Stellar",
    done: "The proof is on Stellar",
    onChain: true,
    async run(ctx) {
      const withdrawal = await postJson<Withdrawal>("/api/proofs/submit", {
        transferId: ctx.withdrawal!.id,
        signature: ctx.signature,
      });
      ctx.withdrawal = withdrawal;
      if (withdrawal.proof?.method !== "onchain") throw new Error("Exchange A didn't record an on-chain proof.");
      return {
        note: "Exchange A sent prove_control and paid the fee. Anyone can now ask the registry has_proof(wallet, nonce).",
        tx: { hash: withdrawal.proof.txHash, label: "Proof transaction" },
      };
    },
    // A challenge that expired or was replaced needs a new one, and a new signature.
    restartFrom: (code) => (code === "expired" || code === "challenge_replaced" || code === "already_on_chain" ? "challenge" : null),
  },
  {
    key: "pay_wallet",
    story: 1,
    todo: "Exchange A pays the wallet",
    done: "Exchange A paid the wallet",
    onChain: true,
    async run(ctx) {
      const withdrawal = await postJson<Withdrawal>(`/api/transfers/${ctx.withdrawal!.id}/pay`);
      ctx.withdrawal = withdrawal;
      if (!withdrawal.payment) throw new Error("Exchange A didn't record the payment.");
      return {
        note: `${formatAssetAmount(withdrawal.payout.amount, withdrawal.payout.asset)}, with the transfer ID as its memo ID.`,
        tx: { hash: withdrawal.payment.txHash, label: "Payment transaction" },
      };
    },
  },
  {
    key: "find",
    story: 2,
    todo: "Exchange A finds Exchange B and builds the record",
    done: "Exchange A found Exchange B and built the record",
    onChain: false,
    async run(ctx) {
      ctx.transfer = await postJson<VaspTransfer>("/api/transfers", {});
      return {
        note: `The registry links the destination account to ${ctx.transfer.to}, whose stellar.toml gives the endpoint and the key to seal for. The record names Ana and Lucas, both made up.`,
      };
    },
  },
  {
    key: "send",
    story: 2,
    todo: "Exchange A sends the sealed record and commits its hash",
    done: "Exchange A sent the sealed record and committed its hash",
    onChain: true,
    async run(ctx) {
      const transfer = await postJson<VaspTransfer>(`/api/transfers/${ctx.transfer!.id}/send`);
      ctx.transfer = transfer;
      if (!transfer.commit) throw new Error("Exchange A didn't record the commit.");
      return {
        note: "The record went straight to Exchange B, sealed so only Exchange B can read it. Only its salted hash went on Stellar.",
        tx: { hash: transfer.commit.txHash, label: "Commit transaction" },
      };
    },
  },
  {
    key: "check",
    story: 2,
    todo: "Exchange B checks the record",
    done: "Exchange B checked the record",
    onChain: false,
    async run(ctx, config) {
      const inbox = await getJson<InboxView[]>(`/api/vasps/${config.exchangeB.id}/inbox`);
      const entry = inbox.find((e) => e.transferId === ctx.transfer!.id);
      if (!entry) throw new Error("Exchange B has no record for this transfer.");
      const { hashMatches, requirements, customer } = entry.checks;
      const missing = requirements.filter((r) => !r.met).map((r) => r.label);
      if (!hashMatches) throw new Error("The hash on Stellar doesn't match the record Exchange B received.");
      if (missing.length > 0) throw new Error(`The record misses what Brazil's rules ask for: ${missing.join("; ")}.`);
      if (!customer.known) throw new Error("Exchange B doesn't know the beneficiary as its customer.");
      return {
        note: `The hash matches the one on Stellar, the record meets Brazil's rules, and ${customer.name} is a customer.`,
      };
    },
  },
  {
    key: "accept",
    story: 2,
    todo: "Exchange B accepts it on Stellar",
    done: "Exchange B accepted it on Stellar",
    onChain: true,
    async run(ctx, config) {
      const entry = await postJson<InboxView>(`/api/vasps/${config.exchangeB.id}/decide`, {
        transferId: ctx.transfer!.id,
        accept: true,
      });
      if (!entry.decision?.accepted) throw new Error("Exchange B didn't record an acceptance.");
      return {
        note: "Exchange A reads this decision from Stellar, not from Exchange B's word.",
        tx: { hash: entry.decision.txHash, label: "Decision transaction" },
      };
    },
  },
  {
    key: "pay_exchange",
    story: 2,
    todo: "Exchange A pays Exchange B",
    done: "Exchange A paid Exchange B",
    onChain: true,
    async run(ctx) {
      const transfer = await postJson<VaspTransfer>(`/api/transfers/${ctx.transfer!.id}/pay`);
      ctx.transfer = transfer;
      if (!transfer.payment) throw new Error("Exchange A didn't record the payment.");
      const checked = transfer.paymentNotice?.delivered ? " Exchange B checked the payment on Stellar." : "";
      return {
        note:
          transfer.payout.asset === "TREUR"
            ? `${formatAssetAmount(transfer.payout.amount, transfer.payout.asset)} through the demo token, which checked the registry on-chain first. The transfer ID is the muxed ID of its destination.${checked}`
            : `${formatAssetAmount(transfer.payout.amount, transfer.payout.asset)}, with the transfer ID as its memo ID.${checked}`,
        tx: { hash: transfer.payment.txHash, label: "Payment transaction" },
      };
    },
  },
];

const TRANSACTIONS = STEPS.filter((step) => step.onChain).length;

interface StepRun {
  state: StepState;
  seconds?: number;
  outcome?: Outcome;
  error?: { message: string; retryLabel: string };
}

type Phase = "idle" | "running" | "failed" | "finished";

const fresh = (): StepRun[] => STEPS.map(() => ({ state: "todo" }));

export function GuidedDemo({ config }: { config: ReadyConfig }) {
  const [runs, setRuns] = useState<StepRun[]>(fresh);
  const [phase, setPhase] = useState<Phase>("idle");
  const [retryAt, setRetryAt] = useState(0);
  const [ids, setIds] = useState<{ withdrawal: string | null; transfer: string | null }>({ withdrawal: null, transfer: null });
  const [total, setTotal] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const ctx = useRef<Context>({});
  const started = useRef(0);

  // Leaving the page stops the run before its next step.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Focus follows the run: to the steps when it starts, to Try again when a
  // step fails, and to the results when it's done.
  const focusNext = useRef<"steps" | "retry" | "finish" | null>(null);
  const stepsHeading = useRef<HTMLHeadingElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const finishHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const target = focusNext.current;
    if (target === null) return;
    focusNext.current = null;
    ({ steps: stepsHeading, retry: retryButton, finish: finishHeading })[target].current?.focus();
  });

  function setRun(index: number, run: StepRun) {
    setRuns((current) => current.map((r, i) => (i === index ? run : r)));
  }

  async function runFrom(first: number) {
    setPhase("running");
    // Steps from here on run again, so their earlier results go.
    setRuns((current) => current.map((r, i) => (i >= first ? { state: "todo" } : r)));
    for (let i = first; i < STEPS.length; i++) {
      if (!alive.current) return;
      const step = STEPS[i]!;
      setRun(i, { state: "active" });
      const began = performance.now();
      try {
        const outcome = await step.run(ctx.current, config);
        setRun(i, { state: "done", seconds: (performance.now() - began) / 1000, outcome });
        setIds({ withdrawal: ctx.current.withdrawal?.id ?? null, transfer: ctx.current.transfer?.id ?? null });
        setAnnouncement(`Step ${i + 1} of ${STEPS.length} done: ${step.done}.`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const restart = step.restartFrom?.(error instanceof RequestError ? error.code : "") ?? null;
        const from = restart === null ? i : STEPS.findIndex((s) => s.key === restart);
        setRun(i, {
          state: "failed",
          error: { message, retryLabel: from === i ? "Try this step again" : `Try again from step ${from + 1}` },
        });
        setRetryAt(from);
        setPhase("failed");
        setAnnouncement(`Step ${i + 1} didn't work: ${message}`);
        focusNext.current = "retry";
        return;
      }
    }
    setTotal((performance.now() - started.current) / 1000);
    setPhase("finished");
    setAnnouncement("Both stories ran on Stellar testnet.");
    focusNext.current = "finish";
  }

  function start() {
    ctx.current = {};
    started.current = performance.now();
    setIds({ withdrawal: null, transfer: null });
    setTotal(null);
    focusNext.current = "steps";
    void runFrom(0);
  }

  const active = runs.findIndex((r) => r.state === "active");
  return (
    <div className="flex flex-col gap-8">
      <p role="status" className="sr-only">
        {announcement}
      </p>

      <section aria-labelledby="run-heading" className={CARD}>
        <div className="flex flex-col gap-2">
          <h2 id="run-heading" className="font-display text-2xl leading-tight text-balance">
            Both stories, one button
          </h2>
          <p className="text-sm text-pretty text-muted-foreground">
            {STEPS.length} steps on Stellar testnet, {TRANSACTIONS} of them transactions. Each waits for its transaction
            to land, so a run takes 30 seconds to a minute. Demo accounts sign, so you need no wallet, and every run makes new
            transfers with fresh IDs.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          {phase === "idle" && <Button onClick={start}>Run the guided demo</Button>}
          {phase === "running" && (
            <Button loading>
              Running step {active + 1} of {STEPS.length}…
            </Button>
          )}
          {(phase === "failed" || phase === "finished") && (
            <Button variant="secondary" onClick={start}>
              {phase === "finished" ? "Run it again" : "Start over"}
            </Button>
          )}
        </div>
      </section>

      <h2 ref={stepsHeading} tabIndex={-1} className="sr-only">
        The steps
      </h2>
      {([1, 2] as const).map((story) => (
        <section key={story} aria-labelledby={`story-${story}`} className={CARD}>
          <div className="flex flex-col gap-1">
            <h3 id={`story-${story}`} className="font-display text-2xl leading-tight text-balance">
              {story === 1 ? "Story 1: Ana withdraws to her own wallet" : "Story 2: Ana sends €2,000 to Lucas at Exchange B"}
            </h3>
            <p className="text-sm text-pretty text-muted-foreground">
              {story === 1
                ? "Exchange A must make sure a self-hosted wallet is hers before it pays out more than €1,000."
                : "Between two exchanges, a Travel Rule record goes with the money: sealed and sent off-chain, with its hash on Stellar."}
            </p>
          </div>
          <StepList>
            {STEPS.map((step, i) =>
              step.story === story ? (
                <DemoStepItem
                  key={step.key}
                  step={step}
                  run={runs[i]!}
                  retry={i === runs.findIndex((r) => r.state === "failed") ? () => void runFrom(retryAt) : null}
                  retryRef={retryButton}
                />
              ) : null,
            )}
          </StepList>
        </section>
      ))}

      {phase === "finished" && ids.withdrawal && ids.transfer && (
        <section aria-labelledby="finish-heading" className={CARD}>
          <div className="flex flex-col gap-2">
            <h2 ref={finishHeading} id="finish-heading" tabIndex={-1} className="font-display text-2xl leading-tight text-balance outline-hidden">
              Both stories ran on Stellar testnet
            </h2>
            <p className="text-sm text-pretty text-muted-foreground">
              {TRANSACTIONS} transactions in {Math.round(total ?? 0)} seconds. Each timeline shows every step with its
              transaction, and re-checks it against Stellar from your browser.
            </p>
          </div>
          <ul className="flex flex-col">
            <li>
              <TextLink href={`/transfers/${ids.withdrawal}`}>Timeline of Ana&apos;s withdrawal</TextLink>
            </li>
            <li>
              <TextLink href={`/transfers/${ids.transfer}`}>Timeline of Ana&apos;s transfer to Lucas</TextLink>
            </li>
            <li>
              <TextLink href="/exchange-a">The transfer in Exchange A&apos;s console</TextLink>
            </li>
            <li>
              <TextLink href="/exchange-b">The record in Exchange B&apos;s console</TextLink>
            </li>
            <li>
              <TextLink href="/ana">Story 1 again, with your own wallet</TextLink>
            </li>
          </ul>
        </section>
      )}
    </div>
  );
}

function DemoStepItem({
  step,
  run,
  retry,
  retryRef,
}: {
  step: DemoStep;
  run: StepRun;
  retry: (() => void) | null;
  retryRef: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <Step state={run.state} title={run.state === "done" ? step.done : step.todo}>
      {run.state === "active" && (
        <p>{step.onChain ? "Waiting for the transaction to land on Stellar, about 5 seconds…" : "Working…"}</p>
      )}
      {run.outcome && <p>{run.outcome.note}</p>}
      {run.outcome?.tx && <TxRef hash={run.outcome.tx.hash} label={run.outcome.tx.label} />}
      {run.seconds !== undefined && <p className="text-xs tabular-nums">{tookText(run.seconds)}</p>}
      {run.state === "failed" && run.error && (
        <div className="mt-1">
          <Alert
            title="This step didn't work"
            action={
              retry && (
                <Button ref={retryRef} variant="secondary" onClick={retry}>
                  {run.error.retryLabel}
                </Button>
              )
            }
          >
            {run.error.message}
          </Alert>
        </div>
      )}
    </Step>
  );
}

/** "Took 3.8 s", or "Took under 0.1 s" for a step that was nearly instant. */
function tookText(seconds: number): string {
  return seconds < 0.05 ? "Took under 0.1 s" : `Took ${seconds.toFixed(1)} s`;
}
