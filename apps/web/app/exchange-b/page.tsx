import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { ExchangeIdentity } from "@/components/exchange-identity";
import { PageShell } from "@/components/page-header";
import { SetupNeeded } from "@/components/setup-needed";
import { serverConfig } from "@/lib/server/config";
import { listInbox } from "@/lib/server/inbox";
import { publicConfig } from "@/lib/server/public-config";
import { services } from "@/lib/server/services";
import { ExchangeBConsole } from "./console";

export const metadata: Metadata = {
  title: "Exchange B console · Manifest",
  description:
    "Exchange B opens the Travel Rule records other exchanges send it, checks each against the hash on Stellar and Brazil's rules, and accepts or rejects it on Stellar.",
};

export default function ExchangeBPage() {
  return (
    <PageShell
      kicker="Story 2 · The receiving exchange"
      title="Exchange B console"
      note="Demo money and made-up people only."
      intro={
        <>
          <p>
            Exchange B, in Brazil, holds Lucas&apos;s account. When another exchange sends him money, its Travel Rule
            record arrives here first, sealed so only Exchange B can read it.
          </p>
          <p>
            Exchange B checks the record against the hash the sender committed on Stellar and against Brazil&apos;s
            rules, then answers on Stellar. The sender pays only after an acceptance.
          </p>
        </>
      }
    >
      <Suspense fallback={<InboxSkeleton />}>
        <Inbox />
      </Suspense>
    </PageShell>
  );
}

/** The part that depends on the request: this server's settings and Exchange B's records. */
async function Inbox() {
  // Settings come from the environment at request time, not at build time.
  await connection();
  const config = publicConfig();
  if (!config.ready) return <SetupNeeded missing={config.missing} />;

  const { exchangeB } = serverConfig();
  const entries = await listInbox(services(), exchangeB.id);
  return (
    <>
      <ExchangeIdentity
        name="Exchange B"
        id={exchangeB.id}
        account={exchangeB.keypair.publicKey()}
        tomlPath="/exchange-b/.well-known/stellar.toml"
      />
      <ExchangeBConsole vaspId={exchangeB.id} initial={entries} />
    </>
  );
}

/** Shaped like the inbox it stands in for, so nothing jumps when it arrives. */
function InboxSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <p role="status" className="sr-only">
        Loading Exchange B&apos;s inbox…
      </p>
      <div aria-hidden className="h-24 rounded-lg border border-border bg-card" />
      <div aria-hidden className="flex flex-col gap-4">
        <div className="h-6 w-44 rounded-md bg-muted motion-safe:animate-pulse" />
        <div className="flex flex-col gap-5 rounded-lg border border-border bg-card p-5 sm:p-6">
          <div className="h-6 w-64 max-w-full rounded-md bg-muted motion-safe:animate-pulse" />
          <div className="flex flex-col gap-4">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="flex gap-3">
                <div className="size-7 shrink-0 rounded-sm bg-muted motion-safe:animate-pulse" />
                <div className="h-8 flex-1 rounded-md bg-muted motion-safe:animate-pulse" />
              </div>
            ))}
          </div>
          <div className="h-10 w-48 rounded-md bg-muted motion-safe:animate-pulse" />
        </div>
      </div>
    </div>
  );
}
