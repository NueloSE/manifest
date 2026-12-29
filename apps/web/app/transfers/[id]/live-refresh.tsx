"use client";

import { useRouter } from "next/navigation";
import { startTransition } from "react";
import { usePoll } from "@/lib/use-poll";

/** Reloads the timeline every few seconds while the transfer is under way, and says so. */
export function LiveRefresh() {
  const router = useRouter();
  usePoll(async () => {
    startTransition(() => router.refresh());
  }, 4000);
  return <p className="text-sm text-muted-foreground">This transfer is under way. The timeline updates on its own.</p>;
}
