import { Text, View } from "nsh";

import type { OperationApprovalVm } from "./operation-approval.ts";

export function Fact(props: {
  readonly label: string;
  readonly value: string;
  /** A code that is compared letter by letter. */
  readonly mono?: boolean;
}) {
  return (
    <View class="flex-row items-start gap-2">
      <Text class="w-[62px] shrink-0 text-(--text-label) text-fg-muted">{props.label}</Text>
      <Text class={`min-w-0 flex-1 text-(--text-label) text-fg ${props.mono ? "font-mono" : ""}`}>
        {props.value}
      </Text>
    </View>
  );
}

/** Who asks, from which Computer, and what it changes. Values wrap, so nothing is hidden. */
export function ApprovalFacts(props: { readonly approval: OperationApprovalVm }) {
  return (
    <View class="gap-1">
      <Fact label="Agent" value={props.approval.agent} />
      <Fact label="From" value={props.approval.fromComputer} />
      <Fact label="Target" value={props.approval.targetComputer} />
    </View>
  );
}
