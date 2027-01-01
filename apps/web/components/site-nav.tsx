"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { focusRing } from "./button";

const LINKS = [
  { href: "/demo", label: "Guided demo" },
  { href: "/ana", label: "Withdraw" },
  { href: "/exchange-a", label: "Exchange A" },
  { href: "/exchange-b", label: "Exchange B" },
  { href: "/payouts", label: "Payouts" },
  { href: "/registry", label: "Registry" },
] as const;

/** The pages of the demo, with the one open marked as current. */
export function SiteNav() {
  return <NavLinks pathname={usePathname()} />;
}

/**
 * The links themselves. On a phone the row scrolls sideways rather than
 * wrapping. With no pathname, as while the page streams in, none is current.
 */
export function NavLinks({ pathname }: { pathname: string | null }) {
  return (
    <nav aria-label="Demo pages" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="flex min-w-max items-center gap-1">
        {LINKS.map(({ href, label }) => {
          const current = pathname !== null && (pathname === href || pathname.startsWith(`${href}/`));
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? "page" : undefined}
                className={`relative inline-flex min-h-10 items-center rounded-sm px-2.5 text-sm text-muted-foreground transition-colors duration-150 ease-out-quart hover:text-foreground motion-reduce:transition-none aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:after:absolute aria-[current=page]:after:inset-x-2.5 aria-[current=page]:after:bottom-1 aria-[current=page]:after:h-0.5 aria-[current=page]:after:bg-accent ${focusRing}`}
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
