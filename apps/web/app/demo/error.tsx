"use client";

import { PageError } from "@/components/page-error";

export default function DemoError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <PageError
      error={error}
      retry={retry}
      message="Something went wrong on our side while loading the demo. Try again in a moment."
    />
  );
}
