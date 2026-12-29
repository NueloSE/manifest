import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { focusRing } from "@/components/button";
import { formatWholeEuros } from "@/lib/format";
import { ApiError, transferIdFrom } from "@/lib/server/http";
import { publicConfig } from "@/lib/server/public-config";
import { getWithdrawal, publicView, services } from "@/lib/server/withdrawals";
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
      <header className="flex flex-col gap-4">
        <Link
          href="/"
          className={`-mx-1 inline-flex min-h-10 w-fit items-center gap-1.5 rounded-sm px-1 text-sm text-muted-foreground hover:text-foreground ${focusRing}`}
        >
          <ArrowLeft aria-hidden className="size-4" />
          Manifest
        </Link>
        <div className="flex flex-col gap-3">
          <p className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
            <span className="rounded-full border border-input px-2.5 py-0.5">Stellar testnet</span>
            <span>Demo money only. Nothing here has real value.</span>
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">Withdraw to your own wallet</h1>
          <p className="text-pretty text-muted-foreground">
            Ana is withdrawing euros from Exchange A to a wallet she holds herself. Under EU rules, a withdrawal above{" "}
            {formatWholeEuros(PROOF_THRESHOLD_EUR)} to a self-hosted wallet needs proof that she controls it. With
            Manifest, that proof is one signature.
          </p>
        </div>
      </header>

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

function SetupNeeded({ missing }: { missing: string[] }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
      <h2 className="text-lg font-semibold">This demo isn&apos;t set up yet</h2>
      <p className="text-sm text-pretty text-muted-foreground">
        It needs the Manifest registry on testnet and the demo accounts. In a clone of the repository, run{" "}
        <code className="font-mono text-foreground">npm run setup</code>, then restart{" "}
        <code className="font-mono text-foreground">npm run dev</code>.
      </p>
      <p className="text-sm text-pretty break-words text-muted-foreground">
        Missing settings: <span className="font-mono">{missing.join(", ")}</span>
      </p>
    </section>
  );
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
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="h-28 rounded-lg bg-muted motion-safe:animate-pulse" />
          <div className="h-28 rounded-lg bg-muted motion-safe:animate-pulse" />
        </div>
        <div className="h-10 w-full rounded-md bg-muted motion-safe:animate-pulse sm:w-64" />
        <div className="h-10 w-44 rounded-md bg-muted motion-safe:animate-pulse" />
      </div>
    </div>
  );
}
