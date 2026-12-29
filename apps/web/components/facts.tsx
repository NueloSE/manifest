import type { ReactNode } from "react";

/** Terms and their values: stacked on a phone, in two columns from sm up. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">{children}</dl>;
}

export function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground sm:py-2">{term}</dt>
      <dd className="min-w-0 sm:py-2">{children}</dd>
    </>
  );
}
