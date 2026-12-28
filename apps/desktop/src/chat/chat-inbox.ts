import { type Accessor, computed, signal } from "nsh";
import {
  type NextNameVm,
  type SidebarInboxSliceVm,
  SigoInbox,
  SigoProjection,
  type TerminalTargetVm,
  type WaitingSliceVm,
} from "sigo-native";

import { isPending, mapOperationApprovalSlice, type OperationApprovalVm } from "../inbox/index.ts";
import { watchInbox } from "../inbox/watch-inbox.ts";
import { sameTerminal } from "../shell/terminal-ref.ts";
import { resolveAgentMark } from "../ui/index.ts";

export interface ChatInbox {
  /** The operation this agent asks approval for. */
  readonly approval: Accessor<OperationApprovalVm | null>;
  /** Who waits next, or empty when nobody else does. */
  readonly nextName: Accessor<string>;
}

/** Who waits after the agent of `terminal`. The shell client decides it again at every change. */
function watchNext(terminal: Accessor<TerminalTargetVm>): Accessor<NextNameVm | null> {
  const waiting = signal<Accessor<WaitingSliceVm> | undefined>(undefined);
  void SigoProjection.waiting()
    .then((accessor) => waiting.set(accessor))
    .catch(() => {
      // Without the projection nobody is known to wait.
    });
  return computed(() => {
    const things = waiting()?.().things ?? [];
    if (things.length === 0) return null;
    return SigoInbox.nextWaiting({ terminal: terminal(), page: "" }) ?? null;
  });
}

/** What waits on every computer, as one Chat needs it. */
export function createChatInbox(
  terminal: Accessor<TerminalTargetVm>,
  fixture?: Accessor<SidebarInboxSliceVm | undefined>,
  nextFixture?: Accessor<NextNameVm | null>,
): ChatInbox {
  const inbox = watchInbox(fixture);
  const next = nextFixture ?? (fixture ? () => null : watchNext(terminal));

  return {
    approval: computed(() => {
      const asked = inbox()?.approvals.filter((one) => sameTerminal(terminal(), one)) ?? [];
      // An older decision of the same agent must not hide what it asks now.
      const match = asked.find(isPending) ?? asked[0];
      return match ? mapOperationApprovalSlice(match) : null;
    }),
    nextName: computed(() => {
      const waits = next();
      return waits ? waits.name || resolveAgentMark(waits.agent).label : "";
    }),
  };
}
