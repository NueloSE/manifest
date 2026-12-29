import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { ExchangeIdentity } from "@/components/exchange-identity";
import { PageHeader } from "@/components/page-header";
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
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6 sm:py-16">
      <PageHeader title="Exchange B console" note="Demo money and made-up people only.">
        <p>
          Exchange B, in Brazil, holds Lucas&apos;s account. When another exchange sends him money, its Travel Rule
          record arrives here first, sealed so only Exchange B can read it.
        </p>
        <p>
          Exchange B checks the record against the hash the sender committed on Stellar and against Brazil&apos;s
          rules, then answers on Stellar. The sender pays only after an acceptance.
        </p>
      </PageHeader>

      <Suspense fallback={<InboxSkeleton />}>
        <Inbox />
      </Suspense>
    </main>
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
      <div aria-hidden className="h-24 rounded-xl border border-border bg-card shadow-xs" />
      <div aria-hidden className="flex flex-col gap-4">
        <div className="h-6 w-44 rounded-md bg-muted motion-safe:animate-pulse" />
        <div className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
          <div className="h-6 w-64 max-w-full rounded-md bg-muted motion-safe:animate-pulse" />
          <div className="flex flex-col gap-4">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="flex gap-3">
                <div className="size-8 shrink-0 rounded-full bg-muted motion-safe:animate-pulse" />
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
