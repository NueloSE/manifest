"use client";

import { PageError } from "@/components/page-error";

export default function AnaError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <PageError
      error={error}
      retry={retry}
      message="Something went wrong on our side. Your withdrawal, if you started one, is saved. Try again in a moment."
    />
  );
}
