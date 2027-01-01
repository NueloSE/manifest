import { ExternalLink } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { focusRing } from "./button";

/** Underlined text with a 40 px target. Put it on its own line: in a sentence, the target height breaks the wrap. */
export const linkClass = `-mx-1 inline-flex min-h-10 w-fit items-center gap-1 rounded-sm px-1 font-medium text-foreground underline decoration-accent/45 decoration-[1.5px] underline-offset-4 transition-colors duration-150 ease-out-quart hover:text-accent hover:decoration-accent motion-reduce:transition-none ${focusRing}`;

/** A link to another page of this app. */
export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={`${linkClass} text-sm`}>
      {children}
    </Link>
  );
}

/** A link to another site, which opens in a new tab. */
export function ExternalTextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={`${linkClass} text-sm`}>
      {children}
      <ExternalLink aria-hidden className="size-3.5 shrink-0" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
