"use client";

import { PageError } from "@/components/page-error";

export default function ExchangeBError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <PageError
      error={error}
      retry={retry}
      message="Something went wrong on our side, or Stellar testnet didn't answer. Exchange B's records are saved. Try again in a moment."
    />
  );
}
