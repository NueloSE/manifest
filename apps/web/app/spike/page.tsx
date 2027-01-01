import type { Metadata } from "next";
import { PageShell } from "@/components/page-header";
import { stellarConfig } from "@/lib/stellar";
import { SpikeClient } from "./spike-client";

export const metadata: Metadata = {
  title: "Wallet signing test · Manifest",
  description: "Checks which proofs a Stellar wallet can sign: SEP-53 messages and Soroban authorization entries.",
};

export default function SpikePage() {
  return (
    <PageShell
      kicker="For developers · Nothing is sent"
      title="Wallet signing test"
      note={`Network: ${stellarConfig.network}.`}
      intro={
        <p>
          Manifest proves wallet ownership in one of two ways: a signed message, or an on-chain authorization. This
          page checks which of them a wallet can sign. Each check asks your wallet to sign; nothing is sent to Stellar.
        </p>
      }
    >
      <SpikeClient networkPassphrase={stellarConfig.networkPassphrase} />
    </PageShell>
  );
}
