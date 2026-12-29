import { ExternalLink } from "lucide-react";
import { Address } from "./address";
import { focusRing } from "./button";

/** Who an exchange is on Stellar: its registry ID, its account, and the stellar.toml other exchanges read. */
export function ExchangeIdentity({
  name,
  id,
  account,
  tomlPath,
}: {
  name: string;
  id: string;
  account: string;
  tomlPath: string;
}) {
  return (
    <dl className="grid gap-x-6 gap-y-3 rounded-xl border border-border bg-card p-4 text-sm shadow-xs sm:grid-cols-3 sm:p-5">
      <div className="flex flex-col gap-0.5">
        <dt className="text-muted-foreground">Registry ID</dt>
        <dd className="flex min-h-10 items-center font-mono">{id}</dd>
      </div>
      <div className="flex flex-col gap-0.5">
        <dt className="text-muted-foreground">Stellar account</dt>
        <dd className="flex min-h-10 items-center">
          <Address value={account} label={`${name}'s account`} />
        </dd>
      </div>
      <div className="flex flex-col gap-0.5">
        <dt className="text-muted-foreground">Travel Rule details</dt>
        <dd>
          <a
            href={tomlPath}
            target="_blank"
            rel="noreferrer"
            className={`-mx-1 inline-flex min-h-10 items-center gap-1 rounded-sm px-1 font-mono underline decoration-input underline-offset-4 hover:decoration-foreground ${focusRing}`}
          >
            stellar.toml
            <ExternalLink aria-hidden className="size-3.5 shrink-0" />
            <span className="sr-only"> of {name} (opens in a new tab)</span>
          </a>
        </dd>
      </div>
    </dl>
  );
}
