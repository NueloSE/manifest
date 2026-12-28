import type { Metadata } from "next";
import Link from "next/link";
import { stellarConfig } from "@/lib/stellar";
import { SpikeClient } from "./spike-client";

export const metadata: Metadata = {
  title: "Wallet signing test · Manifest",
  description: "Checks which proofs a Stellar wallet can sign: SEP-53 messages and Soroban authorization entries.",
};

export default function SpikePage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-16">
      <header className="flex flex-col gap-2">
        <Link href="/" className="text-sm text-zinc-500 hover:underline">
          ← Manifest
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">Wallet signing test</h1>
        <p className="text-zinc-600 dark:text-zinc-400">
          Manifest proves wallet ownership in one of two ways: a signed message, or an on-chain authorization. This
          page checks which of them a wallet can sign. Each check asks your wallet to sign; nothing is sent to Stellar.
        </p>
        <p className="text-sm text-zinc-500">Network: {stellarConfig.network}</p>
      </header>
      <SpikeClient networkPassphrase={stellarConfig.networkPassphrase} />
    </main>
  );
}
