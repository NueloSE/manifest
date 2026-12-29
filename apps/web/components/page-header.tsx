import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { focusRing } from "./button";

/** The top of a demo page: the way home, what network it runs on, the title and an introduction. */
export function PageHeader({
  title,
  note = "Demo money only. Nothing here has real value.",
  children,
}: {
  title: string;
  note?: string;
  /** The introduction, as paragraphs. */
  children: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-4">
      <Link
        href="/"
        className={`-mx-1 inline-flex min-h-10 w-fit items-center gap-1.5 rounded-sm px-1 text-sm text-muted-foreground hover:text-foreground ${focusRing}`}
      >
        <ArrowLeft aria-hidden className="size-4" />
        Manifest
      </Link>
      <div className="flex flex-col gap-3">
        <p className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
          <span className="rounded-full border border-input px-2.5 py-0.5">Stellar testnet</span>
          <span>{note}</span>
        </p>
        <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">{title}</h1>
        <div className="flex flex-col gap-3 text-pretty text-muted-foreground">{children}</div>
      </div>
    </header>
  );
}
