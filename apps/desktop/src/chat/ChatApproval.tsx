import { type Accessor, signal, Text, View } from "nsh";

import {
  ApprovalFacts,
  ASK_FOR_ANOTHER_REQUEST,
  decideApproval,
  type OperationApprovalDecision,
  operationApprovalStatus,
  type OperationApprovalVm,
} from "../inbox/index.ts";
import { CapsuleButton } from "../ui/index.ts";

/**
 * An operation the agent asks approval for (`RequestCard`, `approval`). It is not a question of
 * the agent, so it has a card of its own above the one at the bottom (SIGO-1102).
 */
export function ChatApproval(props: { readonly approval: Accessor<OperationApprovalVm> }) {
  const { approval } = props;
  const deciding = signal(false);
  const decide = (decision: OperationApprovalDecision) => {
    if (deciding()) return;
    deciding.set(true);
    void decideApproval(approval(), decision).then(() => deciding.set(false));
  };
  const note = () => {
    const { state } = approval();
    const over = state === "expired" || state === "unavailable";
    const status = operationApprovalStatus(approval());
    return over ? `${status}. ${ASK_FOR_ANOTHER_REQUEST}` : status;
  };
  return (
    <View
      testID="chat-approval-card"
      role="region"
      accessibilityLabel="Approval"
      class="mb-1 rounded-(--radius-panel) corner-squircle border-[0.5px] border-line bg-surface-popover shadow-md px-[18px] py-3.5"
    >
      <Text class="mb-1 text-(--text-body-xl) leading-[22px] font-semibold text-fg">
        {approval().action}
      </Text>
      <ApprovalFacts approval={approval()} />
      <If
        when={approval().state === "pending"}
        else={
          <Text role="status" class="mt-2.5 text-(--text-body) leading-[20px] text-fg-subtle">
            {note()}
          </Text>
        }
      >
        <View
          role="group"
          accessibilityLabel="Approval"
          class="-mr-1 mt-3 flex-row justify-end gap-2"
        >
          <CapsuleButton
            testID="chat-approval-approve"
            size="lg"
            tone="primary"
            label="Approve"
            disabled={deciding()}
            onPress={() => decide("approve")}
          />
          <CapsuleButton
            testID="chat-approval-decline"
            size="lg"
            tone="filled"
            label="Decline"
            disabled={deciding()}
            onPress={() => decide("decline")}
          />
        </View>
      </If>
    </View>
  );
}
