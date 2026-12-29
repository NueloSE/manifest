"use client";

// Shown if the page itself fails to render, for example when the record
// store can't be read. The flow's own errors are handled inside it.

import { CircleAlert } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/button";

export default function AnaError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 py-10 sm:px-6 sm:py-16">
      <div role="alert" className="flex gap-3 rounded-xl border border-destructive/60 bg-card p-5 sm:p-6">
        <CircleAlert aria-hidden className="mt-1 size-5 shrink-0 text-destructive" />
        <div className="flex flex-col gap-2">
          <h1 className="text-lg font-semibold">This page couldn&apos;t load</h1>
          <p className="text-sm text-pretty text-muted-foreground">
            Something went wrong on our side. Your withdrawal, if you started one, is saved. Try again in a moment.
          </p>
          <div className="mt-2">
            <Button variant="secondary" onClick={() => retry()}>
              Try again
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}
