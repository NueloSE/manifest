import type { ReactNode } from "react";

/**
 * Terms and their values, ruled like the fields of a form: stacked on a phone,
 * in two columns from sm up.
 */
export function Facts({ children }: { children: ReactNode }) {
  return (
    <dl className="grid border-t border-dashed border-border text-sm sm:grid-cols-[10rem_1fr] sm:gap-x-6">{children}</dl>
  );
}

export function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="label-caps pt-3 text-muted-foreground sm:flex sm:min-h-12 sm:items-center sm:border-b sm:border-dashed sm:border-border sm:py-1">
        {term}
      </dt>
      <dd className="flex min-h-10 min-w-0 flex-wrap items-center border-b border-dashed border-border pb-2 sm:min-h-12 sm:py-1">
        {children}
      </dd>
    </>
  );
}
