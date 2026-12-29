"use client";

import { PageError } from "@/components/page-error";

export default function TimelineError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <PageError
      error={error}
      retry={retry}
      message="Something went wrong on our side, or Stellar testnet didn't answer. The transfer's records are saved. Try again in a moment."
    />
  );
}
