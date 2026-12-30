// A transfer's timeline: each step in order, who took it, when, and the
// transaction it left on Stellar. Built from what the exchanges recorded, by
// pure functions the page and the tests share. The re-check, which runs in
// the browser, gets only the fields it needs (`recheckSubject`).

import { personName, recordParties, type OwnershipChallenge, type TravelRuleRecord } from "@manifest/sdk";
import { formatAssetAmount, formatEuros, formatWholeEuros } from "./format";
import { exchangeName, isTokenAsset, type InboxEntry, type VaspTransfer } from "./transfer";
import { PROOF_THRESHOLD_EUR, isContractAddress, type Payout, type Proof, type Withdrawal } from "./withdrawal";

/** What a timeline is about: a withdrawal (story 1), or a transfer between exchanges with what the receiver kept (story 2). */
export type TimelineSubject =
  | { kind: "withdrawal"; withdrawal: Withdrawal }
  | { kind: "vasp"; transfer: VaspTransfer; inbox: InboxEntry | null };

export type TimelineState = "done" | "waiting" | "todo" | "failed";

export interface TimelineStep {
  key: string;
  state: TimelineState;
  title: string;
  /** Who took the step, or will. */
  actor: string;
  /** When it happened, as ISO 8601; null until it has. */
  at: string | null;
  /** The transaction it left on Stellar. */
  tx: { hash: string; ledger: number | null; label: string } | null;
  /** What happened, a sentence each. */
  details: string[];
}

export function timelineSteps(subject: TimelineSubject): TimelineStep[] {
  return subject.kind === "withdrawal" ? withdrawalSteps(subject.withdrawal) : transferSteps(subject.transfer, subject.inbox);
}

function withdrawalSteps(w: Withdrawal): TimelineStep[] {
  const threshold = formatWholeEuros(PROOF_THRESHOLD_EUR);
  const passkey = isContractAddress(w.destination);
  const steps: TimelineStep[] = [
    {
      key: "start",
      state: "done",
      title: `Ana asked to withdraw ${formatEuros(w.amount)} to her ${passkey ? "passkey " : ""}wallet`,
      actor: "Ana",
      at: w.createdAt,
      tx: null,
      details: [
        ...(passkey ? ["It's a passkey wallet: a contract account (C...) that only Ana's passkey can sign for."] : []),
        "Exchange A asked the registry who holds the wallet. No exchange has linked it, so it's self-hosted.",
        w.proofRequired
          ? `That's above ${threshold}, so under the EU's rules Exchange A needs proof that Ana controls the wallet.`
          : `That's ${threshold} or less, so Exchange A needs no proof of ownership.`,
      ],
    },
  ];

  if (w.proofRequired) {
    const issued = w.challenge;
    steps.push({
      key: "challenge",
      state: issued ? "done" : "todo",
      title: issued ? "Exchange A issued a challenge" : "Exchange A issues a challenge",
      actor: "Exchange A",
      at: issued?.issuedAt ?? null,
      tx: null,
      details: issued
        ? ["It names this withdrawal, the wallet and the amount, and expires after 10 minutes. Its hash is the proof's nonce."]
        : [],
    });
    steps.push(proofStep(w.proof, issued !== undefined, passkey));
  }

  const paid = w.payment;
  const payout = formatAssetAmount(w.payout.amount, w.payout.asset);
  steps.push(
    paid
      ? {
          key: "payment",
          state: "done",
          title: "Exchange A paid the wallet",
          actor: "Exchange A",
          at: paid.at,
          tx: { hash: paid.txHash, ledger: paid.ledger, label: "Payment" },
          details: passkey
            ? [
                `${payout}, through DEMOEUR's token contract, which is how a contract account is paid.`,
                "A contract call can't carry a memo, so this record is what ties the payment to the withdrawal.",
              ]
            : [
                `${payout}, with the transfer ID as its memo ID.`,
                ...(w.payout.createsAccount ? ["The wallet wasn't on testnet yet, so the payment created it."] : []),
              ],
        }
      : {
          key: "payment",
          state: w.status === "waiting_for_proof" ? "todo" : "waiting",
          title: "Exchange A pays the wallet",
          actor: "Exchange A",
          at: null,
          tx: null,
          details: w.status === "waiting_for_proof" ? [] : [`Ready to pay ${payout}. Send it from Ana's page.`],
        },
  );
  return steps;
}

function proofStep(proof: Proof | undefined, challenged: boolean, passkey: boolean): TimelineStep {
  if (!proof) {
    return {
      key: "proof",
      state: challenged ? "waiting" : "todo",
      title: "Ana's wallet proves it's hers",
      actor: "Ana's wallet",
      at: null,
      tx: null,
      details: challenged
        ? [passkey ? "Waiting for Ana to sign the challenge with her passkey." : "Waiting for Ana to sign the challenge in her wallet."]
        : [],
    };
  }
  if (proof.method === "onchain") {
    return {
      key: "proof",
      state: "done",
      title: "Ana's wallet proved it's hers, on Stellar",
      actor: "Ana's wallet",
      at: proof.at,
      tx: { hash: proof.txHash, ledger: proof.ledger, label: "Proof" },
      details: [
        passkey
          ? "Ana's passkey signed an authorization for the registry's prove_control call, and the wallet's own contract checked that signature on Stellar. Exchange A sent the call and paid the fee."
          : "The wallet signed an authorization for the registry's prove_control call; Exchange A sent it and paid the fee.",
        "From now on, anyone can ask the registry has_proof(wallet, nonce).",
      ],
    };
  }
  return {
    key: "proof",
    state: "done",
    title: "Ana's wallet signed the challenge",
    actor: "Ana's wallet",
    at: proof.at,
    tx: null,
    details: [
      "A SEP-53 signed message, which Exchange A checked against the wallet's key. It's free and leaves no transaction on Stellar.",
    ],
  };
}

function transferSteps(t: VaspTransfer, inbox: InboxEntry | null): TimelineStep[] {
  const to = exchangeName(t.to);
  const { originator, beneficiary } = names(t.record);
  const steps: TimelineStep[] = [
    {
      key: "start",
      state: "done",
      title: `Exchange A started a transfer of ${formatEuros(t.amount)}`,
      actor: "Exchange A",
      at: t.createdAt,
      tx: null,
      details: [`From ${originator}, its customer, to ${beneficiary} at ${to}.`],
    },
    {
      key: "found",
      state: "done",
      title: `Exchange A found ${to} through the registry`,
      actor: "Exchange A",
      at: t.createdAt,
      tx: null,
      details: [
        `The registry links the destination account to ${t.to}, so this is a transfer between exchanges and the Travel Rule applies.`,
        `${to}'s stellar.toml, at ${t.counterparty.homeDomain}, gave its Travel Rule endpoint and the key to seal records for.`,
      ],
    },
    t.delivery
      ? {
          key: "send",
          state: "done",
          title: `Exchange A sent the sealed record to ${to}`,
          actor: "Exchange A",
          at: t.delivery.at,
          tx: null,
          details: [
            `Sealed so only ${to} can open it, and sent off-chain, straight to ${to}.`,
            ...(inbox ? [`${to} opened it and computed the same hash.`] : []),
          ],
        }
      : { key: "send", state: "todo", title: `Exchange A sends the sealed record to ${to}`, actor: "Exchange A", at: null, tx: null, details: [] },
    t.commit
      ? {
          key: "commit",
          state: "done",
          title: "Exchange A committed the record's hash on Stellar",
          actor: "Exchange A",
          at: t.commit.at,
          tx: { hash: t.commit.txHash, ledger: t.commit.ledger, label: "Commit" },
          details: [
            "Only the record's salted hash goes on-chain, with the transfer ID and the two exchanges' registry IDs. No personal data.",
          ],
        }
      : {
          key: "commit",
          state: "todo",
          title: "Exchange A commits the record's hash on Stellar",
          actor: "Exchange A",
          at: null,
          tx: null,
          details: [],
        },
  ];

  const decision = decisionOf(t, inbox);
  if (!decision) {
    steps.push({
      key: "decision",
      state: t.commit ? "waiting" : "todo",
      title: `${to} accepts or rejects it on Stellar`,
      actor: to,
      at: null,
      tx: null,
      details: t.commit ? [`Waiting for ${to} to decide.`] : [],
    });
  } else {
    const tx = decision.txHash ? { hash: decision.txHash, ledger: decision.ledger, label: "Decision" } : null;
    steps.push(
      decision.accepted
        ? {
            key: "decision",
            state: "done",
            title: `${to} accepted the record on Stellar`,
            actor: to,
            at: decision.at,
            tx,
            details: [
              `${to} checked the record against the hash on Stellar and against Brazil's rules, and that ${beneficiary} is its customer.`,
            ],
          }
        : {
            key: "decision",
            state: "failed",
            title: `${to} rejected the record on Stellar`,
            actor: to,
            at: decision.at,
            tx,
            details: ["Exchange A pays only transfers that Stellar shows as accepted, so this one ends here."],
          },
    );
    if (!decision.accepted) return steps;
  }

  const payout = formatAssetAmount(t.payout.amount, t.payout.asset);
  if (t.payment) {
    const byToken = isTokenAsset(t.record.transfer.asset);
    const notice = inbox?.payment
      ? [
          `${to} checked the payment on Stellar: ${byToken ? "the transfer ID in its destination" : "its memo"}, its amount, and that it came from Exchange A's account.`,
        ]
      : t.paymentNotice && !t.paymentNotice.delivered
        ? [`${to} hasn't heard about the payment yet. Exchange A can tell it again from its console.`]
        : [];
    steps.push({
      key: "payment",
      state: "done",
      title: `Exchange A paid ${to}`,
      actor: "Exchange A",
      at: t.payment.at,
      tx: { hash: t.payment.txHash, ledger: t.payment.ledger, label: "Payment" },
      details: byToken
        ? [
            `${payout}, through the demo token. Before it moved the money, the token asked the registry on-chain and found the transfer accepted; it pays each transfer once.`,
            `The payment names the transfer in its destination: ${to}'s account with the transfer ID as muxed ID, since a contract call can't carry a memo.`,
            ...notice,
          ]
        : [`${payout}, with the transfer ID as its memo ID, after Stellar showed the transfer as accepted.`, ...notice],
    });
  } else {
    steps.push({
      key: "payment",
      state: decision?.accepted ? "waiting" : "todo",
      title: `Exchange A pays ${to}`,
      actor: "Exchange A",
      at: null,
      tx: null,
      details: decision?.accepted ? [`Accepted on Stellar. Exchange A hasn't sent the ${payout} yet.`] : [],
    });
  }
  return steps;
}

/** The decision, as the sender read it from Stellar or the receiver made it; the receiver's has the transaction. */
function decisionOf(t: VaspTransfer, inbox: InboxEntry | null) {
  const sender = t.decision;
  const receiver = inbox?.decision;
  if (sender) {
    return {
      accepted: sender.accepted,
      txHash: sender.txHash ?? receiver?.txHash ?? null,
      ledger: sender.ledger ?? receiver?.ledger ?? null,
      at: receiver?.at ?? sender.at,
    };
  }
  return receiver ? { ...receiver } : null;
}

function names(record: TravelRuleRecord) {
  const parties = recordParties(record);
  return { originator: personName(parties.originator), beneficiary: personName(parties.beneficiary) };
}

// --- What the re-check needs ---------------------------------------------------

/** The parts of a transfer the re-check compares with Stellar. It runs in the browser, so it gets no more. */
export type RecheckSubject =
  | {
      kind: "withdrawal";
      id: string;
      exchange: string;
      amount: string;
      destination: string;
      payout: Payout;
      challenge: OwnershipChallenge | null;
      proof: Proof | null;
      paymentTx: string | null;
    }
  | {
      kind: "vasp";
      id: string;
      from: string;
      to: string;
      destination: string;
      homeDomain: string;
      record: TravelRuleRecord;
      /** The record's salt, hex; null before the record is sealed. */
      salt: string | null;
      commitTx: string | null;
      /** The decision as recorded off-chain; the re-check reads the real one from Stellar. */
      decision: { accepted: boolean; txHash: string | null } | null;
      paymentTx: string | null;
    };

export function recheckSubject(subject: TimelineSubject): RecheckSubject {
  if (subject.kind === "withdrawal") {
    const w = subject.withdrawal;
    return {
      kind: "withdrawal",
      id: w.id,
      exchange: w.exchange,
      amount: w.amount,
      destination: w.destination,
      payout: w.payout,
      challenge: w.challenge?.challenge ?? null,
      proof: w.proof ?? null,
      paymentTx: w.payment?.txHash ?? null,
    };
  }
  const { transfer: t, inbox } = subject;
  const decision = decisionOf(t, inbox);
  return {
    kind: "vasp",
    id: t.id,
    from: t.from,
    to: t.to,
    destination: t.destination,
    homeDomain: t.counterparty.homeDomain,
    record: t.record,
    salt: t.sealed?.salt ?? null,
    commitTx: t.commit?.txHash ?? null,
    decision: decision ? { accepted: decision.accepted, txHash: decision.txHash } : null,
    paymentTx: t.payment?.txHash ?? null,
  };
}
