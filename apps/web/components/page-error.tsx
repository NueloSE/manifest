"use client";

// What an error.tsx shows when its page fails to render, for example when the
// record store or Stellar testnet can't be read. A page's own steps handle
// their errors inside the page.

import { CircleAlert } from "lucide-react";
import { useEffect } from "react";
import { Button } from "./button";

export function PageError({ error, retry, message }: { error: unknown; retry: () => void; message: string }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 py-10 sm:px-6 sm:py-16">
      <div role="alert" className="flex gap-3 rounded-lg border border-l-4 border-destructive/50 border-l-destructive bg-card p-5 sm:p-6">
        <CircleAlert aria-hidden className="mt-1 size-5 shrink-0 text-destructive" />
        <div className="flex flex-col gap-2">
          <h1 className="font-display text-3xl leading-tight">This page couldn&apos;t load</h1>
          <p className="text-sm text-pretty text-muted-foreground">{message}</p>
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
