import { Check, Clock, Loader2, X, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * Where a step stands. "active" is work this page is doing now; "waiting" is
 * work someone else has to do, such as the other exchange's decision.
 */
export type StepState = "done" | "active" | "waiting" | "failed" | "todo";

// Each state pairs its color with an icon and a word for screen readers, so
// it never depends on color alone.
// The steps read as a checklist on a form: a ticked box when done, a dashed
// line between boxes like the perforation on a tear-off slip.
const STATES: Record<StepState, { label: string; className: string; Icon: LucideIcon | null }> = {
  done: { label: "Done", className: "border-success bg-success text-background", Icon: Check },
  active: { label: "In progress", className: "border-foreground bg-card text-foreground", Icon: Loader2 },
  waiting: { label: "Waiting", className: "border-warning bg-card text-warning", Icon: Clock },
  failed: { label: "Didn't pass", className: "border-destructive bg-destructive text-background", Icon: X },
  todo: { label: "Not yet", className: "border-dashed border-input bg-card text-muted-foreground", Icon: null },
};

/** Steps in order (a numbered list), or checks in no order. */
export function StepList({ ordered = true, children }: { ordered?: boolean; children: ReactNode }) {
  const List = ordered ? "ol" : "ul";
  return <List className="flex flex-col">{children}</List>;
}

export function Step({ state, title, children }: { state: StepState; title: ReactNode; children?: ReactNode }) {
  const { label, className, Icon } = STATES[state];
  return (
    <li className="group relative flex gap-3 pb-5 last:pb-0">
      {/* The line to the next step. */}
      <span
        aria-hidden
        className="absolute top-8 bottom-1 left-3.5 -translate-x-1/2 border-l border-dashed border-input group-last:hidden"
      />
      <span
        aria-hidden
        className={`relative mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-sm border-[1.5px] ${className}`}
      >
        {Icon && (
          <Icon
            strokeWidth={state === "done" || state === "failed" ? 2.75 : 2}
            className={`size-4 ${state === "active" ? "motion-safe:animate-spin" : ""}`}
          />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 pt-1">
        <p className="text-sm font-medium text-pretty">
          <span className="sr-only">{label}: </span>
          {title}
        </p>
        {children && <div className="flex flex-col gap-1 text-sm text-pretty text-muted-foreground">{children}</div>}
      </div>
    </li>
  );
}
