import { Text, View } from "nsh";

import type { OperationApprovalVm } from "./operation-approval.ts";

function Fact(props: { readonly label: string; readonly value: string }) {
  return (
    <View class="flex-row items-start gap-2">
      <Text class="w-[62px] shrink-0 text-(--text-label) text-fg-muted">{props.label}</Text>
      <Text class="min-w-0 flex-1 text-(--text-label) text-fg">{props.value}</Text>
    </View>
  );
}

/** Who asks, from which Computer, and what it changes. Values wrap, so nothing is hidden. */
export function ApprovalFacts(props: { readonly approval: OperationApprovalVm }) {
  const { agent, fromComputer, targetComputer } = props.approval;
  return (
    <View class="gap-1">
      <Fact label="Agent" value={agent} />
      <Fact label="From" value={fromComputer} />
      <Fact label="Target" value={targetComputer} />
    </View>
  );
}
