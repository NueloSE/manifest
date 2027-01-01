import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { focusRing } from "./button";

/** A section that opens on demand, for details most people skip. */
export function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group rounded-md border border-border bg-background/60">
      <summary
        className={`flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden ${focusRing}`}
      >
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out-quart group-open:rotate-90 motion-reduce:transition-none"
        />
        {title}
      </summary>
      <div className="flex flex-col gap-3 border-t border-dashed border-border px-4 py-4 text-sm">{children}</div>
    </details>
  );
}
