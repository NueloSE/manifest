"use client";

// Story 2 in the browser, Exchange A's side. Prepare a transfer (find the
// receiving exchange, build the record), send the record (sealed for that
// exchange, then its salted hash committed on Stellar), wait for the
// exchange's decision on Stellar, then pay. Each step calls this app's API.

import { Clock, ExternalLink } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Address } from "@/components/address";
import { Alert } from "@/components/alert";
import { Button, focusRing } from "@/components/button";
import { CARD } from "@/components/card";
import { Disclosure } from "@/components/disclosure";
import { FoldableCard } from "@/components/foldable-card";
import { RecordDetails, recordNames } from "@/components/record-details";
import { TransferStatusBadge } from "@/components/status-badge";
import { Step, StepList, type StepState } from "@/components/steps";
import { TextLink, linkClass } from "@/components/text-link";
import { TxLink } from "@/components/tx-link";
import { RequestError, getJson, postJson } from "@/lib/api";
import { formatAssetAmount, formatEuros, formatWholeEuros } from "@/lib/format";
import {
  CONSOLE_LIST_LIMIT,
  DEFAULT_TRANSFER_EUR,
  exchangeConsole,
  exchangeName,
  isTokenAsset,
  type VaspTransfer,
} from "@/lib/transfer";
import { usePoll } from "@/lib/use-poll";
import { MAX_WITHDRAWAL_EUR, centsToEuros, parseEuroCents } from "@/lib/withdrawal";

export interface CustomerOption {
  handle: string;
  name: string;
}

/** How often to ask for the other exchange's decision while one is pending. */
const POLL_MS = 3_000;
const AMOUNT_RULE = `Enter an amount from €0.01 to ${formatWholeEuros(MAX_WITHDRAWAL_EUR)}, with at most 2 decimals.`;

export function ExchangeAConsole({
  initial,
  originators,
  beneficiaries,
  destination,
  receiver,
}: {
  initial: VaspTransfer[];
  originators: CustomerOption[];
  beneficiaries: CustomerOption[];
  /** The receiving exchange's account, which the transfers pay. */
  destination: string;
  /** The receiving exchange's registry ID. */
  receiver: string;
}) {
  const [transfers, setTransfers] = useState(initial);
  const [created, setCreated] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // Bumped by every change made here, so a poll that overlaps one doesn't undo it.
  const changes = useRef(0);

  function update(transfer: VaspTransfer) {
    changes.current += 1;
    setTransfers((current) => current.map((t) => (t.id === transfer.id ? transfer : t)));
  }

  function add(transfer: VaspTransfer) {
    changes.current += 1;
    setTransfers((current) => [transfer, ...current.filter((t) => t.id !== transfer.id)]);
    setCreated(transfer.id);
  }

  // The decision is on Stellar: ask for it while a transfer waits for one.
  const waiting = transfers.some((t) => t.status === "committed");
  usePoll(
    async () => {
      const before = changes.current;
      const latest = await getJson<VaspTransfer[]>("/api/transfers");
      if (changes.current !== before) return;
      const news = latest.flatMap((t) => {
        const previous = transfers.find((p) => p.id === t.id);
        if (previous?.status !== "committed" || (t.status !== "accepted" && t.status !== "rejected")) return [];
        const { beneficiary } = recordNames(t.record);
        return [`${exchangeName(t.to)} ${t.status} the transfer of ${formatEuros(t.amount)} to ${beneficiary}.`];
      });
      setTransfers(latest);
      if (news.length > 0) setAnnouncement(news.join(" "));
    },
    waiting ? POLL_MS : null,
  );

  return (
    <div className="flex flex-col gap-8">
      {/* One live region for progress and news; errors announce themselves through their alerts. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>

      <NewTransfer
        originators={originators}
        beneficiaries={beneficiaries}
        destination={destination}
        receiver={receiver}
        onCreated={add}
        announce={setAnnouncement}
      />

      <section aria-labelledby="transfers-heading" className="flex flex-col gap-4">
        <h2 id="transfers-heading" className="font-display text-2xl leading-tight text-balance">
          Transfers
        </h2>
        {transfers.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-5 text-sm text-pretty text-muted-foreground sm:p-6">
            No transfers yet. Prepare one above, and it shows up here with each step.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {transfers.map((transfer, index) => (
              <li key={transfer.id}>
                <TransferCard
                  transfer={transfer}
                  onChange={update}
                  announce={setAnnouncement}
                  focusOnMount={created === transfer.id}
                  // The newest stays open, and so does any transfer with a step left.
                  foldable={index > 0 && finished(transfer)}
                />
              </li>
            ))}
          </ul>
        )}
        {transfers.length >= CONSOLE_LIST_LIMIT && (
          <p className="text-sm text-pretty text-muted-foreground">Only the {CONSOLE_LIST_LIMIT} newest transfers show here.</p>
        )}
      </section>
    </div>
  );
}

function NewTransfer({
  originators,
  beneficiaries,
  destination,
  receiver,
  onCreated,
  announce,
}: {
  originators: CustomerOption[];
  beneficiaries: CustomerOption[];
  destination: string;
  receiver: string;
  onCreated: (transfer: VaspTransfer) => void;
  announce: (text: string) => void;
}) {
  const [originator, setOriginator] = useState(originators[0]?.handle ?? "");
  const [beneficiary, setBeneficiary] = useState(beneficiaries[0]?.handle ?? "");
  const [amount, setAmount] = useState(String(DEFAULT_TRANSFER_EUR));
  const [amountError, setAmountError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const amountInput = useRef<HTMLInputElement>(null);
  const receiverName = exchangeName(receiver);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    setProblem(null);
    const cents = parseEuroCents(amount);
    if (cents === null) {
      setAmountError(AMOUNT_RULE);
      amountInput.current?.focus();
      return;
    }
    setAmountError(null);
    setCreating(true);
    announce(`Finding ${receiverName} in the Manifest registry…`);
    try {
      onCreated(await postJson<VaspTransfer>("/api/transfers", { amount: centsToEuros(cents), originator, beneficiary }));
      announce(`Prepared the transfer. Review the record, then send it to ${receiverName}.`);
    } catch (error) {
      announce("");
      if (error instanceof RequestError && error.code === "bad_amount") {
        setAmountError(error.message);
        amountInput.current?.focus();
      } else {
        setProblem(messageOf(error));
      }
    } finally {
      setCreating(false);
    }
  }

  const cents = parseEuroCents(amount);
  return (
    <section aria-labelledby="new-heading" className={CARD}>
      <div className="flex flex-col gap-1">
        <h2 id="new-heading" className="font-display text-2xl leading-tight text-balance">
          New transfer
        </h2>
        <p className="text-sm text-pretty text-muted-foreground">
          Exchange A looks up who holds the account in the Manifest registry, reads that exchange&apos;s
          stellar.toml, and builds the Travel Rule record. Nothing is sent yet.
        </p>
      </div>

      <form onSubmit={create} noValidate className="flex flex-col gap-5">
        <p className="text-sm text-pretty text-muted-foreground">
          <span className="font-medium text-foreground">Demo data only.</span> These people are made up, and their ID
          numbers start with TEST. Don&apos;t enter real personal details anywhere in this demo.
        </p>

        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            id="originator"
            label="Sender at Exchange A"
            value={originator}
            onChange={setOriginator}
            options={originators}
            disabled={creating}
          />
          <Select
            id="beneficiary"
            label={`Recipient at ${receiverName}`}
            value={beneficiary}
            onChange={setBeneficiary}
            options={beneficiaries}
            disabled={creating}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="amount" className="text-sm font-medium">
            Amount in euros
          </label>
          <div className="relative sm:max-w-64">
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground"
            >
              €
            </span>
            <input
              id="amount"
              ref={amountInput}
              name="amount"
              type="text"
              inputMode="decimal"
              autoComplete="transaction-amount"
              spellCheck={false}
              value={amount}
              disabled={creating}
              onChange={(event) => {
                setAmount(event.target.value);
                if (amountError && parseEuroCents(event.target.value) !== null) setAmountError(null);
              }}
              onBlur={() => {
                if (amount.trim() !== "" && parseEuroCents(amount) === null) setAmountError(AMOUNT_RULE);
              }}
              aria-invalid={amountError ? true : undefined}
              aria-describedby={amountError ? "amount-error amount-help" : "amount-help"}
              className={`h-10 w-full rounded-md border border-input bg-background pr-3 pl-7 font-mono text-sm tabular-nums disabled:opacity-60 aria-invalid:border-destructive ${focusRing}`}
            />
          </div>
          {amountError && (
            <p id="amount-error" className="text-sm text-destructive">
              {amountError}
            </p>
          )}
          <p id="amount-help" className="text-sm text-pretty text-muted-foreground">
            Demo money, up to {formatWholeEuros(MAX_WITHDRAWAL_EUR)}. Between exchanges, EU rules ask for a record
            whatever the amount.
          </p>
        </div>

        <div className="flex flex-col gap-0.5 text-sm">
          <span className="text-muted-foreground">Pays {receiverName}&apos;s account</span>
          <span className="flex min-h-10 items-center">
            <Address value={destination} label={`${receiverName}'s account`} />
          </span>
        </div>

        {problem && <Alert title="Couldn't prepare the transfer">{problem}</Alert>}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" loading={creating}>
            {cents === null ? "Prepare the transfer" : `Prepare ${formatEuros(centsToEuros(cents))}`}
          </Button>
          {creating && (
            <span className="text-sm text-pretty text-muted-foreground">
              Finding {receiverName} in the registry and reading its stellar.toml…
            </span>
          )}
        </div>
      </form>
    </section>
  );
}

function Select({
  id,
  label,
  value,
  onChange,
  options,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: CustomerOption[];
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        name={id}
        value={value}
        disabled={disabled}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        className={`h-10 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60 ${focusRing}`}
      >
        {options.map((option) => (
          <option key={option.handle} value={option.handle}>
            {option.name}
          </option>
        ))}
      </select>
    </div>
  );
}

type Action = "sending" | "paying" | "notifying";

interface Problem {
  action: Action;
  title: string;
  message: string;
}

/** One of a transfer card's actions: an API call, and the words around it. */
interface Task {
  action: Action;
  path: string;
  progress: string;
  /** What to announce when it worked. */
  done: (result: VaspTransfer) => string;
  /** After a failure: whether the transfer, as it is now, still needs this action. */
  pending: (current: VaspTransfer) => boolean;
  failure: (current: VaspTransfer) => string;
}

function TransferCard({
  transfer,
  onChange,
  announce,
  focusOnMount,
  foldable,
}: {
  transfer: VaspTransfer;
  onChange: (transfer: VaspTransfer) => void;
  announce: (text: string) => void;
  focusOnMount: boolean;
  /** Whether its steps can fold away under its header. */
  foldable: boolean;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const next = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focusOnMount) heading.current?.focus();
  }, [focusOnMount]);

  const names = recordNames(transfer.record);
  const receiver = exchangeName(transfer.to);
  const receiverConsole = exchangeConsole(transfer.to);
  const payout = formatAssetAmount(transfer.payout.amount, transfer.payout.asset);
  const { id, sealed, delivery, commit, decision, payment, paymentNotice } = transfer;

  /** Runs one of the card's actions; on failure, reloads the transfer to show how far it got. */
  async function run(task: Task) {
    setProblem(null);
    setAction(task.action);
    announce(task.progress);
    try {
      const result = await postJson<VaspTransfer>(task.path);
      onChange(result);
      announce(task.done(result));
      // The button that had focus is gone: move focus to what replaced it.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) next.current?.focus();
      });
    } catch (error) {
      announce("");
      const current = await getJson<VaspTransfer>(`/api/transfers/${id}`).catch(() => null);
      if (current) onChange(current);
      if (!current || task.pending(current)) {
        setProblem({ action: task.action, title: task.failure(current ?? transfer), message: messageOf(error) });
      }
    } finally {
      setAction(null);
    }
  }

  const send = () =>
    run({
      action: "sending",
      path: `/api/transfers/${id}/send`,
      progress: `Sealing the record for ${receiver}, sending it, and committing its hash on Stellar…`,
      done: () => `Sent and committed. Waiting for ${receiver} to decide on Stellar.`,
      pending: (current) => !current.commit,
      failure: (current) => (current.delivery ? "The hash wasn't committed" : "The record wasn't sent"),
    });
  const pay = () =>
    run({
      action: "paying",
      path: `/api/transfers/${id}/pay`,
      progress: `Exchange A is sending ${payout}…`,
      done: (result) => (result.paymentNotice?.delivered === false ? `Paid, but ${receiver} wasn't told yet.` : "Paid."),
      pending: (current) => current.status !== "paid",
      failure: () => "The payment didn't go through",
    });
  const notify = () =>
    run({
      action: "notifying",
      path: `/api/transfers/${id}/pay`,
      progress: `Telling ${receiver} about the payment…`,
      done: (result) => (result.paymentNotice?.delivered ? `${receiver} has the payment.` : `${receiver} still wasn't told.`),
      pending: (current) => current.paymentNotice?.delivered !== true,
      failure: () => `Couldn't reach ${receiver}`,
    });

  const sending = action === "sending";
  const sendFailed = problem?.action === "sending";
  const states: Record<"send" | "commit" | "decision" | "pay", StepState> = {
    send: delivery ? "done" : sending ? "active" : sendFailed ? "failed" : "todo",
    commit: commit ? "done" : sending && delivery ? "active" : sendFailed && delivery ? "failed" : "todo",
    decision: decision ? (decision.accepted ? "done" : "failed") : commit ? "waiting" : "todo",
    pay: payment ? "done" : action === "paying" ? "active" : problem?.action === "paying" ? "failed" : "todo",
  };

  return (
    <FoldableCard
      headingId={`transfer-${id}`}
      headingRef={heading}
      heading={`${formatEuros(transfer.amount)} to ${names.beneficiary} at ${receiver}`}
      details={
        <>
          From {names.originator} · Transfer ID <span className="font-mono break-all tabular-nums">{id}</span>
        </>
      }
      badge={<TransferStatusBadge status={transfer.status} />}
      foldable={foldable}
    >

      <StepList>
        <Step state="done" title={`Found ${receiver}`}>
          <p>
            The Manifest registry links the account to <span className="font-mono">{transfer.to}</span>. Its
            stellar.toml names {transfer.counterparty.name ?? receiver}, its Travel Rule inbox and its encryption
            key.
          </p>
          <p>
            <a href={transfer.counterparty.tomlUrl} target="_blank" rel="noreferrer" className={linkClass}>
              View its stellar.toml
              <ExternalLink aria-hidden className="size-3.5 shrink-0" />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </p>
        </Step>
        <Step
          state={states.send}
          title={delivery ? `Sent the sealed record to ${receiver}` : `Send the sealed record to ${receiver}`}
        >
          {(delivery || sending) && (
            <p>
              Encrypted with {receiver}&apos;s published key, so only {receiver} can read it. {receiver} opened it,
              checked it, and computed the same hash.
            </p>
          )}
        </Step>
        <Step state={states.commit} title={commit ? "Committed the hash on Stellar" : "Commit the hash on Stellar"}>
          {(commit || sending) && <p>Only a salted hash goes on-chain: no names, no amounts.</p>}
          {commit && (
            <p>
              <TxLink hash={commit.txHash}>View the commit</TxLink>
            </p>
          )}
        </Step>
        <Step
          state={states.decision}
          title={
            decision
              ? `${receiver} ${decision.accepted ? "accepted" : "rejected"} it on Stellar`
              : `${receiver} decides on Stellar`
          }
        >
          {!decision && commit && (
            <p>
              {receiver} checks the record against the hash and its country&apos;s rules, then answers on Stellar.
              Exchange A reads the answer from Stellar, not from {receiver}.
            </p>
          )}
          {decision?.txHash && (
            <p>
              <TxLink hash={decision.txHash}>View the decision</TxLink>
            </p>
          )}
        </Step>
        {decision?.accepted !== false && (
          <Step state={states.pay} title={payment ? `Paid ${receiver}` : `Pay ${receiver}`}>
            {payment && (
              <>
                {isTokenAsset(transfer.record.transfer.asset) ? (
                  <p>
                    {payout} through the demo token, which asked the registry on-chain and found the transfer
                    accepted before it moved the money. It went to {receiver}&apos;s account with the transfer ID as
                    muxed ID, so {receiver} can match it to this record.
                  </p>
                ) : (
                  <p>
                    {payout} to {receiver}&apos;s account, with the transfer ID as memo ID, so {receiver} can match it
                    to this record.
                  </p>
                )}
                <p>
                  <TxLink hash={payment.txHash}>View the payment</TxLink>
                </p>
              </>
            )}
          </Step>
        )}
      </StepList>

      <div ref={next} tabIndex={-1} className="flex flex-col gap-3 outline-hidden">
        {problem && <Alert title={problem.title}>{problem.message}</Alert>}

        {!commit && (
          <ActionRow
            busy={sending}
            progress={`Sealing the record, sending it to ${receiver}, and committing its hash on Stellar. This takes about 10 seconds…`}
          >
            <Button onClick={send} loading={sending} disabled={action !== null}>
              {sendFailed ? "Try again" : delivery ? "Commit the hash on Stellar" : `Send the record to ${receiver}`}
            </Button>
          </ActionRow>
        )}

        {transfer.status === "committed" && (
          <div className="flex gap-2 text-sm">
            <Clock aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
            <div className="flex flex-col gap-1">
              <p className="text-pretty">
                Waiting for {receiver} to accept or reject the record on Stellar. This page updates on its own.
              </p>
              {receiverConsole && (
                <p>
                  <a href={receiverConsole} target="_blank" rel="noreferrer" className={linkClass}>
                    Open {receiver}&apos;s console
                    <ExternalLink aria-hidden className="size-3.5 shrink-0" />
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </p>
              )}
            </div>
          </div>
        )}

        {transfer.status === "accepted" && (
          <>
            <p className="text-sm text-pretty text-muted-foreground">
              Stellar shows {receiver} accepted, so Exchange A can pay.
            </p>
            <ActionRow busy={action === "paying"} progress={`Exchange A is sending ${payout}. This takes about 5 seconds…`}>
              <Button onClick={pay} loading={action === "paying"} disabled={action !== null}>
                {problem?.action === "paying" ? "Try again" : `Pay ${payout}`}
              </Button>
            </ActionRow>
          </>
        )}

        {transfer.status === "rejected" && (
          <Alert tone="info" title={`${receiver} rejected the record`}>
            Exchange A won&apos;t pay this transfer, and {names.originator}&apos;s euros stay at Exchange A.
          </Alert>
        )}

        {transfer.status === "paid" && paymentNotice && !paymentNotice.delivered && problem?.action !== "notifying" && (
          <Alert
            tone="info"
            title={`${receiver} hasn't heard about the payment yet`}
            action={
              <Button variant="secondary" onClick={notify} loading={action === "notifying"}>
                Tell {receiver} again
              </Button>
            }
          >
            The payment is on Stellar. {paymentNotice.error ?? ""}
          </Alert>
        )}
        {problem?.action === "notifying" && (
          <div>
            <Button variant="secondary" onClick={notify} loading={action === "notifying"}>
              Try again
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <Disclosure title="The Travel Rule record">
          <RecordDetails record={transfer.record} />
        </Disclosure>
        {sealed && (
          <Disclosure title="What goes on Stellar">
            <Hash term="Payload hash, public in the registry" value={sealed.payloadHash} />
            <Hash term={`Salt, shared only with ${receiver}`} value={sealed.salt} />
            <p className="text-pretty text-muted-foreground">
              The hash is SHA-256 of the salt and the record as canonical JSON. Without the salt, nobody can test
              guesses against it, such as a name and an amount.
            </p>
          </Disclosure>
        )}
      </div>
      <TextLink href={`/transfers/${id}`}>Open its timeline</TextLink>
    </FoldableCard>
  );
}

/** Nothing left to do: rejected, or paid with the receiving exchange told. */
function finished(transfer: VaspTransfer): boolean {
  return transfer.status === "rejected" || (transfer.status === "paid" && transfer.paymentNotice?.delivered !== false);
}

function ActionRow({ busy, progress, children }: { busy: boolean; progress: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      {children}
      {busy && <span className="text-sm text-pretty text-muted-foreground">{progress}</span>}
    </div>
  );
}

function Hash({ term, value }: { term: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-muted-foreground">{term}</span>
      <span className="font-mono text-xs break-all">{value}</span>
    </div>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}
