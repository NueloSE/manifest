import { fakeCustomersOf } from "@manifest/sdk";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { ExchangeIdentity } from "@/components/exchange-identity";
import { PageHeader } from "@/components/page-header";
import { SetupNeeded } from "@/components/setup-needed";
import { serverConfig } from "@/lib/server/config";
import { publicConfig } from "@/lib/server/public-config";
import { services } from "@/lib/server/services";
import { listTransfers, transferView } from "@/lib/server/transfers";
import { ExchangeAConsole, type CustomerOption } from "./console";

export const metadata: Metadata = {
  title: "Exchange A console · Manifest",
  description:
    "Exchange A sends a transfer to Exchange B with its Travel Rule record, sealed so only Exchange B can read it, and commits only a salted hash on Stellar.",
};

export default function ExchangeAPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6 sm:py-16">
      <PageHeader title="Exchange A console" note="Demo money and made-up people only.">
        <p>
          Exchange A, in Spain, sends Ana&apos;s euros to her brother Lucas, a customer of Exchange B in Brazil.
          Before it pays, Exchange B must have the Travel Rule record: who sends, who receives, and how much.
        </p>
        <p>
          The record goes straight to Exchange B, sealed so only Exchange B can read it. Stellar gets a salted hash
          of it and Exchange B&apos;s answer, nothing more.
        </p>
      </PageHeader>

      <Suspense fallback={<ConsoleSkeleton />}>
        <Console />
      </Suspense>
    </main>
  );
}

/** The part that depends on the request: this server's settings and Exchange A's transfers. */
async function Console() {
  // Settings come from the environment at request time, not at build time.
  await connection();
  const config = publicConfig();
  if (!config.ready) return <SetupNeeded missing={config.missing} />;

  const { exchangeA, exchangeB } = serverConfig();
  const transfers = await listTransfers(services());
  return (
    <>
      <ExchangeIdentity
        name="Exchange A"
        id={exchangeA.id}
        account={exchangeA.keypair.publicKey()}
        tomlPath="/exchange-a/.well-known/stellar.toml"
      />
      <ExchangeAConsole
        initial={transfers.map(transferView)}
        originators={customerOptions(exchangeA.id)}
        beneficiaries={customerOptions(exchangeB.id)}
        destination={exchangeB.keypair.publicKey()}
        receiver={exchangeB.id}
      />
    </>
  );
}

function customerOptions(vasp: string): CustomerOption[] {
  return fakeCustomersOf(vasp).map((customer) => ({
    handle: customer.handle,
    name: `${customer.givenName} ${customer.familyName}`,
  }));
}

/** Shaped like the console it stands in for, so nothing jumps when it arrives. */
function ConsoleSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <p role="status" className="sr-only">
        Loading Exchange A&apos;s console…
      </p>
      <div aria-hidden className="h-24 rounded-xl border border-border bg-card shadow-xs" />
      <div
        aria-hidden
        className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6"
      >
        <div className="flex flex-col gap-2">
          <div className="h-6 w-36 rounded-md bg-muted motion-safe:animate-pulse" />
          <div className="h-4 w-full max-w-md rounded-md bg-muted motion-safe:animate-pulse" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="h-16 rounded-md bg-muted motion-safe:animate-pulse" />
          <div className="h-16 rounded-md bg-muted motion-safe:animate-pulse" />
        </div>
        <div className="h-10 w-full rounded-md bg-muted motion-safe:animate-pulse sm:w-64" />
        <div className="h-10 w-48 rounded-md bg-muted motion-safe:animate-pulse" />
      </div>
    </div>
  );
}
