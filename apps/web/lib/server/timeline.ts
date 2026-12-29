// What the timeline page shows: a withdrawal, or a transfer between
// exchanges with what the receiving exchange kept of it. In the demo both
// exchanges run on this server, so one page can show both halves; in
// production each exchange would show its own.

import "server-only";
import type { TimelineSubject } from "@/lib/timeline";
import type { Services } from "./services";
import { inboxKey } from "./store";
import { refreshTransfer, transferView } from "./transfers";
import { publicView } from "./withdrawals";

/** The withdrawal or transfer with this ID, or null when this server has neither. */
export async function loadTimeline(s: Services, id: string): Promise<TimelineSubject | null> {
  const withdrawal = await s.store.get("withdrawals", id);
  if (withdrawal) return { kind: "withdrawal", withdrawal: publicView(withdrawal) };

  const transfer = await s.store.get("transfers", id);
  if (!transfer) return null;
  const [fresh, inbox] = await Promise.all([
    // If Stellar can't be read just now, show the transfer as saved.
    refreshTransfer(s, transfer).catch(() => transfer),
    s.store.get("inbox", inboxKey(transfer.to, id)),
  ]);
  if (inbox) delete inbox.busy;
  return { kind: "vasp", transfer: transferView(fresh), inbox };
}
