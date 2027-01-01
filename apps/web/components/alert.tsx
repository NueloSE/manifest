import { CircleAlert, Info } from "lucide-react";
import type { ReactNode } from "react";

/**
 * A message in the flow. "error" is for something that failed; "info" is for
 * news that needs no alarm, such as a signature the person cancelled.
 */
export function Alert({
  tone = "error",
  title,
  children,
  action,
}: {
  tone?: "error" | "info";
  title: string;
  children?: ReactNode;
  /** A recovery action, such as a Try again button. */
  action?: ReactNode;
}) {
  const error = tone === "error";
  const Icon = error ? CircleAlert : Info;
  return (
    <div
      role={error ? "alert" : "status"}
      className={`flex gap-3 rounded-md border border-l-4 p-4 ${error ? "border-destructive/50 border-l-destructive bg-destructive/5" : "border-border border-l-accent bg-card"}`}
    >
      <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${error ? "text-destructive" : "text-accent"}`} />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium">{title}</p>
        {children && <div className="text-sm text-pretty break-words text-muted-foreground">{children}</div>}
        {action && <div className="mt-2">{action}</div>}
      </div>
    </div>
  );
}
