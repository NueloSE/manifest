import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { SetupNeeded } from "@/components/setup-needed";
import { formatWholeEuros } from "@/lib/format";
import { ApiError, transferIdFrom } from "@/lib/server/http";
import { publicConfig } from "@/lib/server/public-config";
import { getWithdrawal, publicView } from "@/lib/server/withdrawals";
import { services } from "@/lib/server/services";
import { PROOF_THRESHOLD_EUR } from "@/lib/withdrawal";
import { WithdrawalFlow, type Resume } from "./withdrawal-flow";

export const metadata: Metadata = {
  title: "Withdraw to your own wallet · Manifest",
  description:
    "Ana withdraws from Exchange A to a self-hosted Stellar wallet and proves it's hers with one signature, as EU rules require above €1,000.",
};

export default function AnaPage({ searchParams }: PageProps<"/ana">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6 sm:py-16">
      <PageHeader title="Withdraw to your own wallet">
        <p>
          Ana is withdrawing euros from Exchange A to a wallet she holds herself. Under EU rules, a withdrawal above{" "}
          {formatWholeEuros(PROOF_THRESHOLD_EUR)} to a self-hosted wallet needs proof that she controls it. With
          Manifest, that proof is one signature.
        </p>
      </PageHeader>

      <Suspense fallback={<FlowSkeleton />}>
        <Flow searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

/** The part that depends on the request: this server's settings, and the withdrawal in ?transfer=. */
async function Flow({ searchParams }: { searchParams: PageProps<"/ana">["searchParams"] }) {
  // Settings come from the environment at request time, not at build time.
  await connection();
  const config = publicConfig();
  if (!config.ready) return <SetupNeeded missing={config.missing} />;
  const { transfer } = await searchParams;
  return <WithdrawalFlow config={config} resume={await resume(transfer)} />;
}

async function resume(transfer: string | string[] | undefined): Promise<Resume> {
  if (typeof transfer !== "string" || transfer === "") return null;
  try {
    return { withdrawal: publicView(await getWithdrawal(services(), transferIdFrom(transfer))) };
  } catch (error) {
    // A malformed or unknown ID: say so, and offer a new withdrawal.
    if (error instanceof ApiError) return { missing: transfer.slice(0, 40) };
    throw error;
  }
}

/** Shaped like the form it stands in for, so nothing jumps when the form arrives. */
function FlowSkeleton() {
  return (
    <div className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
      <p role="status" className="sr-only">
        Loading the withdrawal form…
      </p>
      <div aria-hidden className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <div className="h-6 w-40 rounded-md bg-muted motion-safe:animate-pulse" />
          <div className="h-4 w-72 max-w-full rounded-md bg-muted motion-safe:animate-pulse" />
        </div>
        <div className="grid gap-3">
          <div className="h-20 rounded-lg bg-muted motion-safe:animate-pulse" />
          <div className="h-20 rounded-lg bg-muted motion-safe:animate-pulse" />
          <div className="h-20 rounded-lg bg-muted motion-safe:animate-pulse" />
        </div>
        <div className="h-10 w-full rounded-md bg-muted motion-safe:animate-pulse sm:w-64" />
        <div className="h-10 w-44 rounded-md bg-muted motion-safe:animate-pulse" />
      </div>
    </div>
  );
}
