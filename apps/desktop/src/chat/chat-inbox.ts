import { type Accessor, computed } from "nsh";
import type { SidebarInboxSliceVm, TerminalTargetVm } from "sigo-native";

import { isPending, mapOperationApprovalSlice, type OperationApprovalVm } from "../inbox/index.ts";
import { inFront, nextWaiting } from "../inbox/needs-you.ts";
import { watchInbox } from "../inbox/watch-inbox.ts";
import { sameTerminal } from "../shell/terminal-ref.ts";

export interface ChatInbox {
  /** The operation this agent asks approval for. */
  readonly approval: Accessor<OperationApprovalVm | null>;
  /** Who waits next, or empty when nobody else does. */
  readonly nextName: Accessor<string>;
}

/** What waits on every computer, as one Chat needs it. */
export function createChatInbox(
  terminal: Accessor<TerminalTargetVm>,
  fixture?: Accessor<SidebarInboxSliceVm | undefined>,
): ChatInbox {
  const inbox = watchInbox(fixture);

  return {
    approval: computed(() => {
      const asked = inbox()?.approvals.filter((one) => sameTerminal(terminal(), one)) ?? [];
      // An older decision of the same agent must not hide what it asks now.
      const match = asked.find(isPending) ?? asked[0];
      return match ? mapOperationApprovalSlice(match) : null;
    }),
    nextName: computed(() => nextWaiting(inbox(), inFront(terminal(), ""))?.name ?? ""),
  };
}
