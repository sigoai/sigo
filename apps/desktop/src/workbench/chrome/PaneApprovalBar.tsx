import { type Accessor, computed, signal } from "nsh";
import { type SidebarInboxSliceVm, type TerminalTargetVm } from "sigo-native";

import { createChatInbox } from "../../chat/index.ts";
import {
  decideApproval,
  type OperationApprovalDecision,
  type OperationApprovalVm,
} from "../../inbox/index.ts";
import { CapsuleButton } from "../../ui/index.ts";
import { PaneMessage } from "./PaneInPaneBars.tsx";

export interface PaneApprovalBarProps {
  readonly paneId: string;
  readonly terminal: Accessor<TerminalTargetVm>;
  /** The terminal is in view. Chat asks in its own card. */
  readonly shown: Accessor<boolean>;
  /** What waits, for fixtures. */
  readonly inbox?: Accessor<SidebarInboxSliceVm | undefined>;
}

/**
 * The operation that the agent in this terminal asks approval for (SIGO-1216). `Needs you` in the
 * sidebar leads here, and a terminal opens in its Terminal view, so the answer is below it.
 */
export function PaneApprovalBar(props: PaneApprovalBarProps) {
  const { approval } = createChatInbox(props.terminal, props.inbox);
  const deciding = signal(false);
  const open = computed(() => {
    const asked = props.shown() ? approval() : null;
    return asked?.state === "pending" || asked?.state === "executing" ? asked : null;
  });

  const decide = async (asked: OperationApprovalVm, decision: OperationApprovalDecision) => {
    if (deciding()) return;
    deciding.set(true);
    await decideApproval(asked, decision);
    deciding.set(false);
  };

  return (
    <>
      {() => {
        const asked = open();
        if (!asked) return null;
        const buttons = (
          <>
            <CapsuleButton
              testID={`pane-approval-approve-${props.paneId}`}
              tone="primary"
              label="Approve"
              disabled={deciding()}
              onPress={() => void decide(asked, "approve")}
            />
            <CapsuleButton
              testID={`pane-approval-decline-${props.paneId}`}
              tone="filled"
              label="Decline"
              disabled={deciding()}
              onPress={() => void decide(asked, "decline")}
            />
          </>
        );
        const executing = asked.state === "executing";
        return (
          <PaneMessage
            testID={`pane-approval-bar-${props.paneId}`}
            title={executing ? "Approved. Applying operation." : `${asked.agent} asks for approval`}
            detail={`${asked.action}. From ${asked.fromComputer}, target ${asked.targetComputer}.`}
            {...(!executing && { buttons })}
          />
        );
      }}
    </>
  );
}
