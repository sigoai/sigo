import { type Accessor, computed, signal } from "nsh";
import { type SidebarInboxSliceVm, SigoProjection, type TerminalTargetVm } from "sigo-native";

import { isPending, mapOperationApprovalSlice, type OperationApprovalVm } from "../inbox/index.ts";
import { inFront, nextWaiting } from "../inbox/needs-you.ts";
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
  const live = signal<Accessor<SidebarInboxSliceVm> | undefined>(undefined);
  if (!fixture) {
    void SigoProjection.sidebarInbox()
      .then((accessor) => live.set(accessor))
      .catch(() => {
        // Without the projection there are no approvals and nothing comes next.
      });
  }
  const inbox = computed(() => (fixture ? fixture() : live()?.()));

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
