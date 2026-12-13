import {
  operationApprovalStatus,
  type OperationApproval,
  type OperationApprovalDecision,
} from "@sigo/terminals/contract";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

const actions = [
  { decision: "decline", label: "Decline" },
  { decision: "approve", label: "Approve" },
] as const;

export function OperationApprovalCard({
  approval,
  onDecision,
}: {
  approval: OperationApproval;
  onDecision?: ((decision: OperationApprovalDecision) => Promise<OperationApproval>) | undefined;
}) {
  const [submitted, setSubmitted] = useState<OperationApproval>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = approval.state === "pending" ? (submitted ?? approval) : approval;
  const { state, agent, origin, target, action } = current;
  const details = [
    ["Agent", agent],
    ["From", origin],
    ["Target", target],
  ];
  async function decide(decision: OperationApprovalDecision) {
    if (!onDecision || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      setSubmitted(await onDecision(decision));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <View
      testID="operation-approval-card"
      className="gap-2 rounded-grouped border-[0.5px] border-line-hair bg-surface-card px-3.5 pb-3.5 pt-3"
    >
      <Text accessibilityLiveRegion="polite" className="text-label font-semibold text-fg-muted">
        {operationApprovalStatus(current)}
      </Text>
      <Text className="text-title font-semibold text-fg">{action}</Text>
      <View className="gap-1">
        {details.map(([label, value]) => (
          <View key={label} className="flex-row gap-2">
            <Text className="w-16 text-body text-fg-muted">{label}</Text>
            <Text className="min-w-0 flex-1 text-body text-fg-muted">{value}</Text>
          </View>
        ))}
      </View>
      {state === "pending" && (
        <View className="flex-row justify-end gap-2">
          {actions.map(({ decision, label }) => (
            <Pressable
              key={decision}
              accessibilityRole="button"
              accessibilityState={{ disabled: busy || !onDecision }}
              disabled={busy || !onDecision}
              onPress={() => void decide(decision)}
              className="min-h-[44px] justify-center rounded-full bg-fill-regular px-3.5"
            >
              <Text className="text-body text-fg">{label}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {state === "unavailable" && (
        <Text className="text-label text-fg-muted">Ask the agent to submit another Request.</Text>
      )}
      {failed && state === "pending" && (
        <Text accessibilityRole="alert" className="text-label text-fg-muted">
          Could not confirm the decision. Check the Request before trying again.
        </Text>
      )}
    </View>
  );
}
