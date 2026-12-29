import { Check, Clock, Minus, type LucideIcon } from "lucide-react";
import { STATUS_LABELS, type WithdrawalStatus } from "@/lib/withdrawal";

// Each status pairs its color with an icon, so it never depends on color alone.
const TONES: Record<WithdrawalStatus, { className: string; Icon: LucideIcon }> = {
  waiting_for_proof: { className: "border-warning/60 text-warning", Icon: Clock },
  no_proof_needed: { className: "border-input text-muted-foreground", Icon: Minus },
  proved: { className: "border-success/60 text-success", Icon: Check },
  paid: { className: "border-success/60 text-success", Icon: Check },
};

export function StatusBadge({ status }: { status: WithdrawalStatus }) {
  const { className, Icon } = TONES[status];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border bg-card px-2.5 py-0.5 text-xs font-medium ${className}`}
    >
      <Icon aria-hidden className="size-3.5" />
      <span className="sr-only">Status: </span>
      {STATUS_LABELS[status]}
    </span>
  );
}
