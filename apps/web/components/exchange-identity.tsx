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
    <dl className="grid gap-x-6 gap-y-3 rounded-lg border border-border bg-card p-4 text-sm sm:grid-cols-3 sm:divide-x sm:divide-dashed sm:divide-border sm:p-5 sm:[&>div:not(:first-child)]:pl-6">
      <div className="flex flex-col gap-0.5">
        <dt className="label-caps text-muted-foreground">Registry ID</dt>
        <dd className="flex min-h-10 items-center font-mono">{id}</dd>
      </div>
      <div className="flex flex-col gap-0.5">
        <dt className="label-caps text-muted-foreground">Stellar account</dt>
        <dd className="flex min-h-10 items-center">
          <Address value={account} label={`${name}'s account`} />
        </dd>
      </div>
      <div className="flex flex-col gap-0.5">
        <dt className="label-caps text-muted-foreground">Travel Rule details</dt>
        <dd>
          <a
            href={tomlPath}
            target="_blank"
            rel="noreferrer"
            className={`-mx-1 inline-flex min-h-10 items-center gap-1 rounded-sm px-1 font-mono underline decoration-accent/45 decoration-[1.5px] underline-offset-4 transition-colors duration-150 ease-out-quart hover:text-accent hover:decoration-accent motion-reduce:transition-none ${focusRing}`}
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
