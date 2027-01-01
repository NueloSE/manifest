import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { truncateMiddle } from "@/lib/format";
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
      className={`-mx-1 inline-flex min-h-10 items-center gap-1 rounded-sm px-1 text-sm font-medium underline decoration-accent/45 decoration-[1.5px] underline-offset-4 transition-colors duration-150 ease-out-quart hover:text-accent hover:decoration-accent motion-reduce:transition-none ${focusRing}`}
    >
      {children}
      <ExternalLink aria-hidden className="size-3.5 shrink-0" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/**
 * A transaction on its own line: what it is, its short hash as the link, and
 * its ledger. Only the hash is the link, so each part wraps whole on a
 * narrow screen.
 */
export function TxRef({
  hash,
  label,
  ledger = null,
  children,
}: {
  hash: string;
  label: string;
  ledger?: number | null;
  /** More about it, after the ledger, such as how long it took. */
  children?: ReactNode;
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-2">
      <span aria-hidden>{label}</span>
      <TxLink hash={hash}>
        <span className="sr-only">{label} </span>
        <span className="font-mono">{truncateMiddle(hash, 6)}</span>
      </TxLink>
      {ledger !== null && <span className="tabular-nums">in ledger {ledger.toLocaleString("en")}</span>}
      {children}
    </p>
  );
}
