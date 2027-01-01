import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { isTransferId } from "@manifest/sdk";
import { Address } from "@/components/address";
import { Alert } from "@/components/alert";
import { buttonClass } from "@/components/button";
import { CARD, SECTION_TITLE } from "@/components/card";
import { Disclosure } from "@/components/disclosure";
import { Fact, Facts } from "@/components/facts";
import { PageShell } from "@/components/page-header";
import { RecordDetails, recordNames } from "@/components/record-details";
import { SetupNeeded } from "@/components/setup-needed";
import { StatusBadge, TransferStatusBadge } from "@/components/status-badge";
import { Step, StepList } from "@/components/steps";
import { TextLink } from "@/components/text-link";
import { TxRef } from "@/components/tx-link";
import { formatAssetAmount, formatDateTime, formatElapsed, formatEuros } from "@/lib/format";
import { publicConfig } from "@/lib/server/public-config";
import { services } from "@/lib/server/services";
import { loadTimeline } from "@/lib/server/timeline";
import { stellarConfig } from "@/lib/stellar";
import { recheckSubject, timelineSteps, type TimelineStep, type TimelineSubject } from "@/lib/timeline";
import { exchangeName } from "@/lib/transfer";
import { LiveRefresh } from "./live-refresh";
import { Recheck } from "./recheck";

export const metadata: Metadata = {
  title: "Transfer timeline · Manifest",
  description:
    "Every step of a transfer: who took it, when, and its transaction on Stellar, with a re-check your browser runs against Stellar itself.",
};

export default function TimelinePage({ params }: PageProps<"/transfers/[id]">) {
  return (
    <PageShell
      kicker="One transfer · Re-checked on Stellar"
      title="Transfer timeline"
      note="Demo money and made-up people only."
      intro={
        <>
          <p>
            Every step of one transfer: who took it, when, and what it left on Stellar. Then re-check it: your browser
            asks Stellar directly, without going through this app.
          </p>
        </>
      }
    >
      <Suspense fallback={<TimelineSkeleton />}>
        <Timeline params={params} />
      </Suspense>
    </PageShell>
  );
}

/** The part that depends on the request: the transfer in the URL, from this server's records. */
async function Timeline({ params }: { params: Promise<{ id: string }> }) {
  // Settings and records are read at request time, not at build time.
  await connection();
  const { id } = await params;
  const config = publicConfig();
  if (!config.ready) return <SetupNeeded missing={config.missing} />;
  if (!isTransferId(id)) return <NotHere title="That isn't a transfer ID" />;

  const subject = await loadTimeline(services(), id);
  if (!subject) return <NotHere title={`There's no transfer ${id} here`} />;

  const steps = timelineSteps(subject);
  const start = steps[0]?.at ?? null;
  return (
    <>
      <Summary subject={subject} demoWallet={config.demoWallet?.address ?? null} />

      <section aria-labelledby="steps-heading" className={CARD}>
        <h2 id="steps-heading" className={SECTION_TITLE}>
          Every step
        </h2>
        <StepList>
          {steps.map((step) => (
            <TimelineEntry key={step.key} step={step} start={start} />
          ))}
        </StepList>
        {!settled(subject) && <LiveRefresh />}
      </section>

      <Recheck
        subject={recheckSubject(subject)}
        config={{
          registryId: config.registryId,
          demoeur: config.demoeur,
          passkeyWalletWasmHash: config.passkeyWalletWasmHash,
          demoToken: config.demoToken,
          networkPassphrase: config.networkPassphrase,
          rpcUrl: stellarConfig.rpcUrl,
          horizonUrl: stellarConfig.horizonUrl,
        }}
      />

      <Details subject={subject} />
    </>
  );
}

/** Whether the transfer has gone as far as it will, so the page can stop refreshing. */
function settled(subject: TimelineSubject): boolean {
  return subject.kind === "withdrawal"
    ? subject.withdrawal.status === "paid"
    : subject.transfer.status === "paid" || subject.transfer.status === "rejected";
}

function Summary({ subject, demoWallet }: { subject: TimelineSubject; demoWallet: string | null }) {
  if (subject.kind === "withdrawal") {
    const w = subject.withdrawal;
    return (
      <section aria-labelledby="summary-heading" className={CARD}>
        <SummaryHeading kind="Story 1 · Withdrawal to a self-hosted wallet" amount={w.amount}>
          <StatusBadge status={w.status} />
        </SummaryHeading>
        <Facts>
          <Fact term="Transfer ID">
            <span className="font-mono break-all">{w.id}</span>
          </Fact>
          <Fact term="From">Ana, at {exchangeName(w.exchange)}</Fact>
          <Fact term="To">
            <span className="flex flex-wrap items-center gap-x-2">
              {w.destination === demoWallet ? "Ana's demo wallet" : "Ana's own wallet"}
              <Address value={w.destination} label="wallet address" />
            </span>
          </Fact>
          <Fact term="Paid as">{formatAssetAmount(w.payout.amount, w.payout.asset)}</Fact>
        </Facts>
        <TextLink href={`/ana?transfer=${w.id}`}>Open it on Ana&apos;s page</TextLink>
      </section>
    );
  }

  const t = subject.transfer;
  const names = recordNames(t.record);
  return (
    <section aria-labelledby="summary-heading" className={CARD}>
      <SummaryHeading kind="Story 2 · Transfer between exchanges" amount={t.amount}>
        <TransferStatusBadge status={t.status} />
      </SummaryHeading>
      <Facts>
        <Fact term="Transfer ID">
          <span className="font-mono break-all">{t.id}</span>
        </Fact>
        <Fact term="From">
          {names.originator}, at {exchangeName(t.from)}
        </Fact>
        <Fact term="To">
          {names.beneficiary}, at {exchangeName(t.to)}
        </Fact>
        <Fact term={`${exchangeName(t.to)}'s account`}>
          <Address value={t.destination} label={`${exchangeName(t.to)}'s account`} />
        </Fact>
        <Fact term="Paid as">{formatAssetAmount(t.payout.amount, t.payout.asset)}</Fact>
      </Facts>
      <div className="flex flex-wrap gap-x-6">
        <TextLink href="/exchange-a">Open Exchange A&apos;s console</TextLink>
        {subject.inbox && <TextLink href="/exchange-b">Open Exchange B&apos;s console</TextLink>}
      </div>
    </section>
  );
}

function SummaryHeading({ kind, amount, children }: { kind: string; amount: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="label-caps text-accent">{kind}</p>
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="summary-heading" className="font-display text-4xl leading-none tabular-nums">
          {formatEuros(amount)}
        </h2>
        {children}
      </div>
    </div>
  );
}

function TimelineEntry({ step, start }: { step: TimelineStep; start: string | null }) {
  const elapsed = step.at && start && step.at !== start ? (Date.parse(step.at) - Date.parse(start)) / 1000 : null;
  return (
    <Step state={step.state} title={step.title}>
      <p className="text-xs">
        <span className="font-medium text-foreground">{step.actor}</span>
        {step.at && (
          <>
            {" · "}
            <time dateTime={step.at}>{formatDateTime(step.at)}</time>
            {elapsed !== null && <span className="tabular-nums"> ({formatElapsed(elapsed)})</span>}
          </>
        )}
      </p>
      {step.details.map((detail) => (
        <p key={detail}>{detail}</p>
      ))}
      {step.tx && <TxRef hash={step.tx.hash} label={`${step.tx.label} transaction`} ledger={step.tx.ledger} />}
    </Step>
  );
}

function Details({ subject }: { subject: TimelineSubject }) {
  if (subject.kind === "withdrawal") {
    const issued = subject.withdrawal.challenge;
    if (!issued) return null;
    return (
      <section aria-label="Details" className="flex flex-col gap-3">
        <Disclosure title="The challenge Ana's wallet signs">
          {issued.message ? (
            <pre className="rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-words">{issued.message}</pre>
          ) : (
            <pre className="rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all">
              {JSON.stringify(issued.challenge, null, 2)}
            </pre>
          )}
          <p className="text-muted-foreground">
            Nonce (the SHA-256 of the challenge&apos;s canonical JSON):{" "}
            <span className="font-mono break-all text-foreground">{issued.nonce}</span>
          </p>
        </Disclosure>
      </section>
    );
  }

  const t = subject.transfer;
  return (
    <section aria-label="Details" className="flex flex-col gap-3">
      <Disclosure title="The Travel Rule record">
        <p className="text-muted-foreground">
          Only the two exchanges see this record; the demo shows it here so you can re-check its hash. Everyone in it is
          made up.
        </p>
        <RecordDetails record={t.record} />
      </Disclosure>
      {t.sealed && (
        <Disclosure title="What goes on Stellar">
          <p className="text-muted-foreground">
            Exchange A commits the SHA-256 of a random salt followed by the record&apos;s canonical JSON. The salt never
            goes on-chain, so nobody can confirm a guess about the record from the hash alone.
          </p>
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[8rem_1fr]">
            <dt className="label-caps pt-0.5 text-muted-foreground">Hash</dt>
            <dd className="font-mono break-all">{t.sealed.payloadHash}</dd>
            <dt className="label-caps pt-0.5 text-muted-foreground">Salt</dt>
            <dd className="font-mono break-all">{t.sealed.salt}</dd>
          </dl>
        </Disclosure>
      )}
    </section>
  );
}

function NotHere({ title }: { title: string }) {
  return (
    <section className={CARD}>
      <Alert tone="info" title={title}>
        Each copy of Manifest keeps its own records, so a transfer made on another copy, such as one running on your own
        computer, isn&apos;t on this one.
      </Alert>
      <div className="flex flex-wrap gap-3">
        <Link href="/demo" className={buttonClass("primary")}>
          Run the guided demo
        </Link>
        <Link href="/" className={buttonClass("secondary")}>
          Go to the start
        </Link>
      </div>
    </section>
  );
}

/** Shaped like the timeline it stands in for, so nothing jumps when it arrives. */
function TimelineSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <p role="status" className="sr-only">
        Loading the timeline…
      </p>
      <div aria-hidden className="h-40 rounded-lg border border-border bg-card" />
      <div aria-hidden className="flex flex-col gap-5 rounded-lg border border-border bg-card p-5 sm:p-6">
        <div className="h-6 w-32 rounded-md bg-muted motion-safe:animate-pulse" />
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="flex gap-3">
            <div className="size-7 shrink-0 rounded-sm bg-muted motion-safe:animate-pulse" />
            <div className="h-12 flex-1 rounded-md bg-muted motion-safe:animate-pulse" />
          </div>
        ))}
      </div>
    </div>
  );
}
