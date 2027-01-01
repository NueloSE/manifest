import type { ReactNode } from "react";

/**
 * A demo page laid out like an annotated form: on a wide screen the title and
 * the explanation sit in a margin column on the left, and stay in view while
 * the work on the right scrolls; on a phone they stack above it.
 */
export function PageShell({
  title,
  kicker,
  note,
  intro,
  children,
}: {
  title: string;
  /** Where the page sits in the demo, such as "Story 1 · Self-hosted withdrawal". */
  kicker: string;
  note?: string;
  /** The introduction, as paragraphs. */
  intro: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="mx-auto grid w-full max-w-6xl flex-1 content-start gap-10 px-4 py-10 sm:px-6 sm:py-14 lg:grid-cols-[19rem_minmax(0,1fr)] lg:gap-16">
      <PageHeader title={title} kicker={kicker} note={note}>
        {intro}
      </PageHeader>
      <div className="flex min-w-0 flex-col gap-8">{children}</div>
    </main>
  );
}

/** The top of a demo page: where it sits in the demo, the title, an introduction and what network it runs on. */
export function PageHeader({
  title,
  kicker,
  note = "Demo money only. Nothing here has real value.",
  children,
}: {
  title: string;
  kicker: string;
  note?: string;
  /** The introduction, as paragraphs. */
  children: ReactNode;
}) {
  return (
    // Sticky only where the column fits on screen, so none of it is cut off.
    <header className="flex flex-col gap-5 self-start lg:[@media(min-height:44rem)]:sticky lg:[@media(min-height:44rem)]:top-10">
      <p className="label-caps text-accent">{kicker}</p>
      <h1 className="font-display text-4xl leading-[1.05] text-balance sm:text-5xl">{title}</h1>
      <div className="flex flex-col gap-3 text-[0.9375rem] leading-relaxed text-pretty text-muted-foreground">
        {children}
      </div>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-dashed border-border pt-4 text-xs text-muted-foreground">
        <span className="label-caps rounded-sm border border-dashed border-input px-1.5 py-0.5">Stellar testnet</span>
        <span>{note}</span>
      </p>
    </header>
  );
}
