import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { Alert } from "@/components/alert";
import { PageHeader } from "@/components/page-header";
import { SetupNeeded } from "@/components/setup-needed";
import { publicConfig } from "@/lib/server/public-config";
import { GuidedDemo } from "./guided-demo";

export const metadata: Metadata = {
  title: "Guided demo · Manifest",
  description:
    "One button runs both Manifest stories on Stellar testnet: a wallet-ownership proof for a withdrawal, and a Travel Rule record between two exchanges.",
};

export default function DemoPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6 sm:py-16">
      <PageHeader title="Guided demo" note="Demo money and made-up people only.">
        <p>
          Ana lives in Spain and has an account at Exchange A. First she withdraws euros to a wallet of her own. Then
          she sends money to her brother Lucas, whose account is at Exchange B in Brazil. The Travel Rule applies to
          both, and here both run on Stellar testnet, one step at a time.
        </p>
      </PageHeader>

      <Suspense fallback={<DemoSkeleton />}>
        <Demo />
      </Suspense>
    </main>
  );
}

/** The part that depends on the request: this server's settings. */
async function Demo() {
  // Settings come from the environment at request time, not at build time.
  await connection();
  const config = publicConfig();
  if (!config.ready) return <SetupNeeded missing={config.missing} />;
  if (!config.demoWallet) {
    return (
      <Alert tone="info" title="This server has no demo wallet">
        The guided demo signs as Ana with the demo wallet that <code className="font-mono">npm run setup</code> makes
        (DEMO_ANA_SECRET_KEY). Run setup again, or try story 1 with your own wallet on Ana&apos;s page.
      </Alert>
    );
  }
  return <GuidedDemo config={config} />;
}

/** Shaped like the demo it stands in for, so nothing jumps when it arrives. */
function DemoSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <p role="status" className="sr-only">
        Loading the guided demo…
      </p>
      <div aria-hidden className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
        <div className="h-6 w-52 rounded-md bg-muted motion-safe:animate-pulse" />
        <div className="h-10 w-full rounded-md bg-muted motion-safe:animate-pulse" />
        <div className="h-10 w-48 rounded-md bg-muted motion-safe:animate-pulse" />
      </div>
      {[0, 1].map((card) => (
        <div key={card} aria-hidden className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
          <div className="h-6 w-72 max-w-full rounded-md bg-muted motion-safe:animate-pulse" />
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="flex gap-3">
              <div className="size-8 shrink-0 rounded-full bg-muted motion-safe:animate-pulse" />
              <div className="h-8 flex-1 rounded-md bg-muted motion-safe:animate-pulse" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
