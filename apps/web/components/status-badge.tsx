import { Check, Clock, Minus, X, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { INBOX_STATUS_LABELS, TRANSFER_STATUS_LABELS, type InboxStatus, type TransferStatus } from "@/lib/transfer";
import { STATUS_LABELS, type WithdrawalStatus } from "@/lib/withdrawal";

export type Tone = "waiting" | "neutral" | "done" | "failed";

// Each tone pairs its color with an icon, so a status never depends on color alone.
const TONES: Record<Tone, { className: string; Icon: LucideIcon }> = {
  waiting: { className: "border-warning/60 text-warning", Icon: Clock },
  neutral: { className: "border-input text-muted-foreground", Icon: Minus },
  done: { className: "border-success/60 text-success", Icon: Check },
  failed: { className: "border-destructive/60 text-destructive", Icon: X },
};

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  const { className, Icon } = TONES[tone];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border bg-card px-2.5 py-0.5 text-xs font-medium ${className}`}
    >
      <Icon aria-hidden className="size-3.5" />
      <span className="sr-only">Status: </span>
      {children}
    </span>
  );
}

const WITHDRAWAL_TONES: Record<WithdrawalStatus, Tone> = {
  waiting_for_proof: "waiting",
  no_proof_needed: "neutral",
  proved: "done",
  paid: "done",
};

/** A withdrawal's status (story 1). */
export function StatusBadge({ status }: { status: WithdrawalStatus }) {
  return <Badge tone={WITHDRAWAL_TONES[status]}>{STATUS_LABELS[status]}</Badge>;
}

const TRANSFER_TONES: Record<TransferStatus, Tone> = {
  ready: "neutral",
  record_sent: "waiting",
  committed: "waiting",
  accepted: "done",
  rejected: "failed",
  paid: "done",
};

/** A transfer's status as the sending exchange sees it (story 2). */
export function TransferStatusBadge({ status }: { status: TransferStatus }) {
  return <Badge tone={TRANSFER_TONES[status]}>{TRANSFER_STATUS_LABELS[status]}</Badge>;
}

const INBOX_TONES: Record<InboxStatus, Tone> = {
  received: "waiting",
  committed: "waiting",
  accepted: "done",
  rejected: "failed",
  paid: "done",
};

/** A received record's status as the receiving exchange sees it (story 2). */
export function InboxStatusBadge({ status }: { status: InboxStatus }) {
  return <Badge tone={INBOX_TONES[status]}>{INBOX_STATUS_LABELS[status]}</Badge>;
}
