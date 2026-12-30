import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { bytesToHex, decodePayoutRequest, decodeSignature } from "@manifest/sdk";
import { PageHeader } from "@/components/page-header";
import { SetupNeeded } from "@/components/setup-needed";
import { publicConfig } from "@/lib/server/public-config";
import { stellarConfig } from "@/lib/stellar";
import { PayoutFlow, type Opened } from "./payout-flow";

export const metadata: Metadata = {
  title: "Prove a wallet before a payout · Manifest",
  description:
    "Anyone who pays out, such as a prize fund or a payroll, asks the payee to prove the wallet is theirs, then checks the proof from the request link alone.",
};

export default function PayoutsPage({ searchParams }: PageProps<"/payouts">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6 sm:py-16">
      <PageHeader title="Prove a wallet before a payout">
        <p>
          Exchanges aren&apos;t the only ones who must pay the right wallet. A prize fund, a payroll or a grant program
          can ask the payee to prove the wallet is theirs before it pays, instead of sending a small test payment
          first.
        </p>
        <p>
          The request is a link. The payee proves with one signature, on Stellar or as a signed message, and the payer
          checks it from the link alone. No sign-up and no exchange: the browser talks to Stellar directly.
        </p>
      </PageHeader>

      <Suspense fallback={<FlowSkeleton />}>
        <Flow searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

/** The part that depends on the request: this server's settings, and the request in ?request=. */
async function Flow({ searchParams }: { searchParams: PageProps<"/payouts">["searchParams"] }) {
  await connection();
  const config = publicConfig();
  if (!config.ready) return <SetupNeeded missing={config.missing} />;
  const { request, signature } = await searchParams;
  return (
    <PayoutFlow
      registryId={config.registryId}
      networkPassphrase={config.networkPassphrase}
      rpcUrl={stellarConfig.rpcUrl}
      horizonUrl={stellarConfig.horizonUrl}
      opened={open(request, signature)}
    />
  );
}

/** The request and signature in the link, checked for shape only: the page checks the proof itself. */
function open(request: string | string[] | undefined, signature: string | string[] | undefined): Opened {
  if (typeof request !== "string" || request === "") return null;
  try {
    const decoded = decodePayoutRequest(request);
    if (typeof signature !== "string" || signature === "") {
      return { request: decoded, signature: null, unreadableSignature: false };
    }
    const bytes = decodeSignature(signature.slice(0, 200))?.bytes;
    return bytes
      ? { request: decoded, signature: bytesToHex(bytes), unreadableSignature: false }
      : { request: decoded, signature: null, unreadableSignature: true };
  } catch {
    return { invalid: true };
  }
}

function FlowSkeleton() {
  return (
    <div className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 shadow-xs sm:p-6">
      <p role="status" className="sr-only">
        Loading the payout request…
      </p>
      <div aria-hidden className="flex flex-col gap-5">
        <div className="h-6 w-48 rounded-md bg-muted motion-safe:animate-pulse" />
        <div className="h-10 w-full rounded-md bg-muted motion-safe:animate-pulse" />
        <div className="h-10 w-full rounded-md bg-muted motion-safe:animate-pulse" />
        <div className="h-10 w-full rounded-md bg-muted motion-safe:animate-pulse sm:w-64" />
        <div className="h-10 w-44 rounded-md bg-muted motion-safe:animate-pulse" />
      </div>
    </div>
  );
}
