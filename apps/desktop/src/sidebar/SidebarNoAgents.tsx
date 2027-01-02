import { AGENTS_LABEL, NO_AGENTS_LABEL } from "@sigo/commands/agent-groups";
import { Text, View } from "nsh";

import { SIDEBAR_HEAD, SIDEBAR_HEAD_NAME } from "./SidebarHeadButton.tsx";
import { SidebarSays } from "./SidebarSays.tsx";

/** `Agents` while nobody works on the computers that are listed: its name and one line. */
export function SidebarNoAgents() {
  return (
    <View
      testID="sidebar-no-agents"
      role="region"
      accessibilityLabel={AGENTS_LABEL}
      class="shrink-0 px-2.5 flex-col gap-px"
    >
      <View class={SIDEBAR_HEAD}>
        <Text class={SIDEBAR_HEAD_NAME}>{AGENTS_LABEL}</Text>
      </View>
      <SidebarSays when={() => true} text={NO_AGENTS_LABEL} />
    </View>
  );
}
