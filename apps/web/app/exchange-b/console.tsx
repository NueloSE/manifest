"use client";

// Story 2 in the browser, Exchange B's side: the records other exchanges
// send it. For each, the checks Exchange B makes before it answers on
// Stellar: who sealed the record, whether its hash is the one committed on
// Stellar, whether it holds what Brazil's rules ask for, and whether the
// beneficiary is a customer here. Then accept or reject it on Stellar, and
// watch for the payment.

import { Check, Clock, ExternalLink, X } from "lucide-react";
import { useRef, useState } from "react";
import { Alert } from "@/components/alert";
import { Button } from "@/components/button";
import { Disclosure } from "@/components/disclosure";
import { FoldableCard } from "@/components/foldable-card";
import { RecordDetails, recordNames } from "@/components/record-details";
import { InboxStatusBadge } from "@/components/status-badge";
import { Step, StepList } from "@/components/steps";
import { TextLink, linkClass } from "@/components/text-link";
import { TxLink } from "@/components/tx-link";
import { getJson, postJson } from "@/lib/api";
import { formatAssetAmount } from "@/lib/format";
import { CONSOLE_LIST_LIMIT, exchangeConsole, exchangeName, isTokenAsset, type InboxView } from "@/lib/transfer";
import { usePoll } from "@/lib/use-poll";

/** While a record waits for its hash or its payment, look often; otherwise, now and then for new records. */
const FAST_MS = 3_000;
const SLOW_MS = 15_000;

export function ExchangeBConsole({ vaspId, initial }: { vaspId: string; initial: InboxView[] }) {
  const [entries, setEntries] = useState(initial);
  const [announcement, setAnnouncement] = useState("");
  const [offline, setOffline] = useState(false);
  // Bumped by every change made here, so a poll that overlaps one doesn't undo it.
  const changes = useRef(0);

  function update(entry: InboxView) {
    changes.current += 1;
    setEntries((current) => current.map((e) => (e.transferId === entry.transferId ? entry : e)));
  }

  /** The inbox as the server has it now, or null if it couldn't be read. */
  async function load(): Promise<InboxView[] | null> {
    try {
      const latest = await getJson<InboxView[]>(`/api/vasps/${vaspId}/inbox`);
      setOffline(false);
      return latest;
    } catch {
      setOffline(true);
      return null;
    }
  }

  const pending = entries.some((e) => e.status === "received" || e.status === "accepted");
  usePoll(
    async () => {
      const before = changes.current;
      const latest = await load();
      if (latest === null || changes.current !== before) return;
      const news = latest.flatMap((entry) => {
        const previous = entries.find((e) => e.transferId === entry.transferId);
        const { beneficiary } = recordNames(entry.record);
        if (!previous) return [`New record from ${exchangeName(entry.from)}, for ${beneficiary}.`];
        if (previous.status !== "paid" && entry.status === "paid") return [`The payment for ${beneficiary} arrived.`];
        if (previous.status === "received" && entry.status === "committed") {
          return [`${exchangeName(entry.from)} committed the hash of ${beneficiary}'s record on Stellar.`];
        }
        return [];
      });
      setEntries(latest);
      if (news.length > 0) setAnnouncement(news.join(" "));
    },
    pending ? FAST_MS : SLOW_MS,
  );

  const senderConsole = exchangeConsole("exchange_a");
  return (
    <section aria-labelledby="inbox-heading" className="flex flex-col gap-4">
      {/* One live region for progress and news; errors announce themselves through their alerts. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="inbox-heading" className="font-display text-2xl leading-tight text-balance">
          Records received
        </h2>
        <p className="text-sm text-muted-foreground">This page checks for new records on its own.</p>
      </div>

      {offline && (
        <Alert tone="info" title="Couldn't refresh the inbox">
          This server or Stellar testnet didn&apos;t answer. What you see may be out of date; the page keeps trying.
        </Alert>
      )}

      {entries.length === 0 ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-border p-5 sm:p-6">
          <p className="text-sm font-medium">No records yet</p>
          <p className="text-sm text-pretty text-muted-foreground">
            When Exchange A sends a transfer to one of Exchange B&apos;s customers, its Travel Rule record arrives here
            first.
          </p>
          {senderConsole && (
            <a href={senderConsole} target="_blank" rel="noreferrer" className={`${linkClass} text-sm`}>
              Open Exchange A&apos;s console
              <ExternalLink aria-hidden className="size-3.5 shrink-0" />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          )}
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {entries.map((entry, index) => (
            <li key={entry.transferId}>
              <InboxCard
                entry={entry}
                vaspId={vaspId}
                onChange={update}
                reload={async () => (await load())?.find((e) => e.transferId === entry.transferId) ?? null}
                announce={setAnnouncement}
                // The newest stays open, and so does any record still waiting for a decision or a payment.
                foldable={index > 0 && (entry.status === "rejected" || entry.status === "paid")}
              />
            </li>
          ))}
        </ul>
      )}
      {entries.length >= CONSOLE_LIST_LIMIT && (
        <p className="text-sm text-pretty text-muted-foreground">Only the {CONSOLE_LIST_LIMIT} newest records show here.</p>
      )}
    </section>
  );
}

function InboxCard({
  entry,
  vaspId,
  onChange,
  reload,
  announce,
  foldable,
}: {
  entry: InboxView;
  vaspId: string;
  onChange: (entry: InboxView) => void;
  /** This entry as the server has it now. */
  reload: () => Promise<InboxView | null>;
  announce: (text: string) => void;
  /** Whether its checks can fold away under its header. */
  foldable: boolean;
}) {
  const [deciding, setDeciding] = useState<"accept" | "reject" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const next = useRef<HTMLDivElement>(null);

  const { transferId, checks, decision, payment, record } = entry;
  const names = recordNames(record);
  const sender = exchangeName(entry.from);
  const me = exchangeName(entry.vasp);
  const [code = record.transfer.asset] = record.transfer.asset.split(":");
  const amount = formatAssetAmount(record.transfer.amount, code);
  const missing = checks.requirements.filter((r) => !r.met);
  const acceptable = checks.hashMatches === true && missing.length === 0 && checks.customer.known;
  const decided = entry.status === "accepted" || entry.status === "rejected" || entry.status === "paid";
  // The beneficiary's account at this exchange, as the record gives it (the other is the Stellar account).
  const customerAccount = record.ivms101.beneficiary.accountNumber.find((a) => !/^G[A-Z2-7]{55}$/.test(a));

  async function decide(accept: boolean) {
    setProblem(null);
    setDeciding(accept ? "accept" : "reject");
    announce(`${accept ? "Accepting" : "Rejecting"} the transfer on Stellar…`);
    try {
      onChange(await postJson<InboxView>(`/api/vasps/${vaspId}/decide`, { transferId, accept }));
      announce(accept ? `Accepted on Stellar. Waiting for ${sender}'s payment.` : "Rejected on Stellar.");
      // The buttons are gone: move focus to what replaced them.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) next.current?.focus();
      });
    } catch (error) {
      announce("");
      // A decision made elsewhere, say in another tab, shows up on reload.
      const current = await reload();
      if (current) onChange(current);
      if (!current?.decision) setProblem(error instanceof Error ? error.message : "Something went wrong. Try again.");
    } finally {
      setDeciding(null);
    }
  }

  return (
    <FoldableCard
      headingId={`record-${transferId}`}
      heading={`${amount} for ${names.beneficiary}`}
      details={
        <>
          From {names.originator} at {sender} · Transfer ID{" "}
          <span className="font-mono break-all tabular-nums">{transferId}</span>
        </>
      }
      badge={<InboxStatusBadge status={entry.status} />}
      foldable={foldable}
    >

      <div className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{me}&apos;s checks</h4>
        <StepList ordered={false}>
          <Step state="done" title={`Sealed by ${sender}`}>
            <p>
              {me} opened it with its own key. The sender&apos;s key is the one {sender} publishes in its
              stellar.toml, so nobody else could have sealed it.
            </p>
            <p>
              <a href={entry.senderToml} target="_blank" rel="noreferrer" className={linkClass}>
                View {sender}&apos;s stellar.toml
                <ExternalLink aria-hidden className="size-3.5 shrink-0" />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </p>
          </Step>
          <Step
            state={checks.hashMatches === null ? "waiting" : checks.hashMatches ? "done" : "failed"}
            title={
              checks.hashMatches === null
                ? "Waiting for the hash on Stellar"
                : checks.hashMatches
                  ? "Matches the hash on Stellar"
                  : "Doesn't match the hash on Stellar"
            }
          >
            <p>
              {checks.hashMatches === null
                ? `${sender} commits the record's salted hash right after sending it. This takes a few seconds.`
                : checks.hashMatches
                  ? `SHA-256 of the salt and this record equals the hash ${sender} committed for this transfer.`
                  : `The hash on Stellar is different, so this isn't the record ${sender} committed. Reject it.`}
            </p>
          </Step>
          <Step
            state={missing.length === 0 ? "done" : "failed"}
            title={
              missing.length === 0
                ? "Complete under Brazil's rules"
                : `Misses ${missing.length} of ${checks.requirements.length} things Brazil's rules ask for`
            }
          >
            <ul className="flex flex-col gap-1">
              {checks.requirements.map((requirement) => (
                <li key={requirement.id} className="flex gap-2">
                  {requirement.met ? (
                    <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                  ) : (
                    <X aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
                  )}
                  <span>
                    <span className="sr-only">{requirement.met ? "Present: " : "Missing: "}</span>
                    {requirement.label}
                  </span>
                </li>
              ))}
            </ul>
          </Step>
          <Step
            state={checks.customer.known ? "done" : "failed"}
            title={
              checks.customer.known
                ? `${checks.customer.name} is a customer here`
                : `The beneficiary isn't a customer of ${me}`
            }
          >
            <p>
              {checks.customer.known
                ? `Account ${customerAccount ?? ""} belongs to ${checks.customer.name}, the name in the record.`
                : `No customer of ${me} has both the account and the name in the record.`}
            </p>
          </Step>
        </StepList>
      </div>

      <div ref={next} tabIndex={-1} className="flex flex-col gap-3 outline-hidden">
        {problem && <Alert title="The decision didn't go through">{problem}</Alert>}

        {!decided && checks.hashMatches === null && (
          <p className="flex gap-2 text-sm text-pretty">
            <Clock aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
            You can accept or reject once {sender} commits the hash on Stellar.
          </p>
        )}

        {!decided && checks.hashMatches !== null && (
          <>
            <p className="text-sm text-pretty text-muted-foreground">
              {acceptable
                ? `Every check passed. The answer goes on Stellar and can't change; ${sender} pays only after an acceptance.`
                : `A check failed, so ${me} can't accept this record. Rejecting it tells ${sender} on Stellar.`}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {acceptable && (
                <Button onClick={() => decide(true)} loading={deciding === "accept"} disabled={deciding !== null}>
                  Accept on Stellar
                </Button>
              )}
              <Button
                variant={acceptable ? "secondary" : "primary"}
                onClick={() => decide(false)}
                loading={deciding === "reject"}
                disabled={deciding !== null}
              >
                Reject on Stellar
              </Button>
              {deciding && (
                <span className="text-sm text-pretty text-muted-foreground">
                  Sending the answer to Stellar. This takes about 5 seconds…
                </span>
              )}
            </div>
          </>
        )}

        {decided && (
          <StepList>
            <Step
              state={entry.status === "rejected" ? "failed" : "done"}
              title={entry.status === "rejected" ? "Rejected on Stellar" : "Accepted on Stellar"}
            >
              {entry.status === "rejected" && <p>{sender} won&apos;t pay this transfer.</p>}
              {decision?.txHash && (
                <p>
                  <TxLink hash={decision.txHash}>View the decision</TxLink>
                </p>
              )}
            </Step>
            {entry.status !== "rejected" && (
              <Step
                state={payment ? "done" : "waiting"}
                title={payment ? `Paid: ${amount} for ${names.beneficiary}` : `Waiting for ${sender}'s payment`}
              >
                {payment ? (
                  <>
                    <p>
                      {me} checked the payment on Stellar:{" "}
                      {isTokenAsset(record.transfer.asset)
                        ? "it names this transfer's ID in its destination, as muxed ID"
                        : "its memo ID is this transfer's ID"}
                      , the amount and asset match, and it comes from an account the registry links to {sender}.
                    </p>
                    <p>
                      <TxLink hash={payment.txHash}>View the payment</TxLink>
                    </p>
                  </>
                ) : (
                  <p>{sender} pays once it reads the acceptance on Stellar.</p>
                )}
              </Step>
            )}
          </StepList>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <Disclosure title="The Travel Rule record">
          <RecordDetails record={record} />
        </Disclosure>
        <Disclosure title="Hashes and envelope">
          <Hash term="Hash computed here, from the record and salt" value={entry.payloadHash} />
          <Hash term="Hash on Stellar" value={entry.onchain?.payloadHash ?? "Not committed yet"} />
          <Hash term={`Salt, from ${sender}`} value={entry.salt} />
          <p className="text-pretty text-muted-foreground">
            The envelope came sealed with NaCl box (X25519 and XSalsa20-Poly1305): {ciphertextBytes(entry)} bytes
            that only {me}&apos;s key opens.
          </p>
        </Disclosure>
      </div>
      <TextLink href={`/transfers/${transferId}`}>Open its timeline</TextLink>
    </FoldableCard>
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

/** The ciphertext's size: base64 carries 3 bytes in 4 characters. */
function ciphertextBytes(entry: InboxView): number {
  const text = entry.envelope.ciphertext;
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  return (text.length / 4) * 3 - padding;
}
