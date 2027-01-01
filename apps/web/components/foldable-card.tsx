"use client";

import { ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode, type Ref } from "react";
import { focusRing } from "./button";
import { CARD } from "./card";

// A folded card: its header only, with less padding than an open one.
const FOLDED =
  "flex flex-col rounded-lg border border-border bg-card px-5 py-3.5 text-card-foreground transition-colors duration-150 ease-out-quart hover:border-input motion-reduce:transition-none sm:px-6";

/**
 * A card whose header always shows and whose body can fold away, so a long
 * list stays short. A card that can't fold always shows its body. One that
 * can starts folded, unless it was open before it could fold: a card the
 * reader is looking at doesn't close under them.
 */
export function FoldableCard({
  headingId,
  heading,
  details,
  badge,
  foldable,
  headingRef,
  children,
}: {
  headingId: string;
  heading: ReactNode;
  /** One line under the heading, such as who sends and the transfer ID. */
  details: ReactNode;
  badge: ReactNode;
  foldable: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(!foldable);
  const bodyId = useId();
  const shown = !foldable || open;

  return (
    <article aria-labelledby={headingId} className={shown ? CARD : FOLDED}>
      <div className="relative flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h3
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className={`font-display leading-tight text-balance outline-hidden ${shown ? "text-2xl" : "text-xl"}`}
          >
            {foldable ? (
              // The button covers the whole header, so the badge and the line under the heading open it too.
              <button
                type="button"
                aria-expanded={open}
                aria-controls={bodyId}
                onClick={() => setOpen((was) => !was)}
                className={`flex cursor-pointer items-start gap-2 rounded-sm text-left after:absolute after:inset-0 after:content-[''] ${focusRing}`}
              >
                <ChevronRight
                  aria-hidden
                  className={`mt-[0.3em] size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out-quart motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
                />
                <span>{heading}</span>
              </button>
            ) : (
              heading
            )}
          </h3>
          <p className={`text-sm text-pretty text-muted-foreground ${foldable ? "pl-6" : ""}`}>{details}</p>
        </div>
        {/* On a phone the badge wraps under the heading: line it up with it. */}
        <div className={foldable ? "pl-6 sm:pl-0" : undefined}>{badge}</div>
      </div>
      <div id={bodyId} hidden={!shown} className={shown ? "flex flex-col gap-5" : undefined}>
        {children}
      </div>
    </article>
  );
}
