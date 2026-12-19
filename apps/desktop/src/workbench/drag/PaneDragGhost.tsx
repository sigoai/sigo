import { Text, View } from "nsh";

import { AgentMark } from "../../ui/index.ts";

export interface PaneDragGhostProps {
  readonly title: string;
  readonly agentKey: string | null;
  readonly isAgent: boolean;
  readonly testID?: string;
}

/**
 * Follow-the-pointer 28px drag preview capsule (`PaneCard.dc.html` `drag=ghost`, Decision 0082).
 *
 * Uses `bg-surface-popover` + `border-line-overlay` + `shadow-overlay` with a 16px `AgentMark`
 * and single-line truncated title capped at `max-w-[220px]`.
 */
export function PaneDragGhost(props: PaneDragGhostProps) {
  return (
    <View
      testID={props.testID ?? "pane-drag-ghost"}
      role="image"
      accessibilityLabel={props.title}
      class="h-[28px] max-w-[220px] flex-row items-center gap-2 pl-2 pr-3 rounded-(--radius-capsule) bg-surface-popover border border-line-overlay shadow-md pointer-events-none select-none"
    >
      <AgentMark
        agent={props.agentKey}
        fallback={props.isAgent ? "agent" : "shell"}
        size="md"
      />
      <Text class="text-(--text-caption) font-medium text-fg truncate min-w-0 shrink">
        {props.title}
      </Text>
    </View>
  );
}
