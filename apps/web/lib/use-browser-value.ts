import { useSyncExternalStore } from "react";

/**
 * A value only the browser knows, such as the page's origin: `serverValue`
 * in the server render and while the page hydrates, then the browser's, so
 * the two renders match.
 */
export function useBrowserValue<T>(read: () => T, serverValue: T): T {
  return useSyncExternalStore(subscribeToNothing, read, () => serverValue);
}

function subscribeToNothing(): () => void {
  return () => {};
}
