"use client";

import { useEffect, useRef } from "react";

/**
 * Calls `poll` every `intervalMs` while the tab is visible, and at once when
 * it becomes visible again. One call at a time; a failed call waits for the
 * next tick. `null` stops it.
 */
export function usePoll(poll: () => Promise<void>, intervalMs: number | null): void {
  const latest = useRef(poll);
  useEffect(() => {
    latest.current = poll;
  });

  useEffect(() => {
    if (intervalMs === null) return;
    const interval = intervalMs;
    let stopped = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function run() {
      if (stopped || running) return;
      clearTimeout(timer);
      running = true;
      try {
        if (document.visibilityState === "visible") await latest.current();
      } catch {
        // The next tick tries again.
      } finally {
        running = false;
      }
      if (!stopped) timer = setTimeout(run, interval);
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") void run();
    }

    timer = setTimeout(run, interval);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [intervalMs]);
}
