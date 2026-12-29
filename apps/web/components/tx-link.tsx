import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { explorerUrl } from "@/lib/withdrawal";
import { focusRing } from "./button";

/** A link to a testnet transaction on Stellar Expert, opening in a new tab. */
export function TxLink({ hash, children }: { hash: string; children: ReactNode }) {
  return (
    <a
      href={explorerUrl("tx", hash)}
      target="_blank"
      rel="noreferrer"
      title={hash}
      className={`-mx-1 inline-flex min-h-10 items-center gap-1 rounded-sm px-1 text-sm font-medium underline decoration-input underline-offset-4 hover:decoration-foreground ${focusRing}`}
    >
      {children}
      <ExternalLink aria-hidden className="size-3.5 shrink-0" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
