import { type Accessor, computed, signal } from "nsh";
import { type SidebarInboxSliceVm, SigoProjection } from "sigo-native";

import { buildHomeStack, nextAsk } from "../home/home-stack.ts";
import { mapOperationApprovalSlice } from "./formatters.ts";
import type { OperationApprovalVm } from "./types.ts";

export interface ChatInbox {
  /** The operation this agent asks approval for. */
  readonly approval: Accessor<OperationApprovalVm | null>;
  /** Who waits next, or empty when nobody else does. */
  readonly nextName: Accessor<string>;
}

/** What waits on every computer, as one Chat needs it. */
export function createChatInbox(
  terminalId: Accessor<string>,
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
      const id = terminalId();
      const match = inbox()?.approvals.find(
        (one) => one.terminalId === id || (id.length === 0 && one.state === "pending"),
      );
      return match ? mapOperationApprovalSlice(match) : null;
    }),
    nextName: computed(() => {
      const cards = buildHomeStack({
        inbox: inbox(),
        bots: undefined,
        devices: [],
        selfEnvironmentId: "",
        activeEnvironmentId: "",
      });
      return nextAsk(cards, terminalId())?.name ?? "";
    }),
  };
}
