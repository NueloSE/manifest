"use client";

import { PageError } from "@/components/page-error";

export default function ExchangeAError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <PageError
      error={error}
      retry={retry}
      message="Something went wrong on our side. Exchange A's transfers are saved. Try again in a moment."
    />
  );
}
