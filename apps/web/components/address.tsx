"use client";

import { Check, Copy, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { truncateMiddle } from "@/lib/format";
import { explorerUrl } from "@/lib/withdrawal";
import { focusRing } from "./button";

const ICON_BUTTON = `-my-2 inline-flex size-10 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-out-quart motion-reduce:transition-none hover:bg-muted hover:text-foreground ${focusRing}`;

/**
 * A Stellar address, shortened, with the full value on hover, a copy button
 * and a link to the testnet explorer.
 */
export function Address({
  value,
  kind = "account",
  label = "address",
}: {
  value: string;
  kind?: "account" | "contract";
  /** What the address is, for screen readers: "wallet address", "registry contract". */
  label?: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // The clipboard can be blocked; the full address stays in the tooltip.
    }
  }

  return (
    <span className="inline-flex max-w-full items-center gap-0.5">
      <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-sm" title={value}>
        {truncateMiddle(value, 4)}
      </span>
      <button type="button" onClick={copy} aria-label={`Copy ${label}`} className={ICON_BUTTON}>
        {copied ? <Check aria-hidden className="size-4 text-success" /> : <Copy aria-hidden className="size-4" />}
      </button>
      <a
        href={explorerUrl(kind, value)}
        target="_blank"
        rel="noreferrer"
        aria-label={`View ${label} on Stellar Expert (opens in a new tab)`}
        className={ICON_BUTTON}
      >
        <ExternalLink aria-hidden className="size-4" />
      </a>
      <span role="status" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </span>
  );
}
