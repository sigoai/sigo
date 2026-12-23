import { Text, View } from "nsh";

import { AgentMark } from "../../ui/index.ts";

export interface PaneDragGhostProps {
  readonly title: string;
  readonly agentKey: string | null;
  readonly isAgent: boolean;
  readonly testID?: string;
}

/** The icon and name that follow the pointer while a pane moves (`MainCards.dc.html`). */
export function PaneDragGhost(props: PaneDragGhostProps) {
  return (
    <View
      testID={props.testID ?? "pane-drag-ghost"}
      role="image"
      accessibilityLabel={props.title}
      class="h-[28px] max-w-[220px] flex-row items-center gap-2 pl-[9px] pr-3 rounded-(--radius-row) corner-squircle bg-surface-popover border border-line-overlay shadow-md pointer-events-none select-none"
    >
      <AgentMark agent={props.agentKey} fallback={props.isAgent ? "agent" : "shell"} size="sm" />
      <Text class="text-(--text-body) font-medium text-fg truncate min-w-0 shrink">
        {props.title}
      </Text>
    </View>
  );
}
