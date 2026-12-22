import { mount, signal, Text } from "nsh";
import { Window } from "nsh/desktop";
import type { SidebarInboxSliceVm } from "sigo-native";

import { AgentNotifications } from "./AgentNotifications.tsx";

const inbox = signal<SidebarInboxSliceVm>({
  connected: true,
  inboxCollapsed: false,
  needsYouCount: 0,
  fallback: [],
  groups: [],
  entries: [],
  approvals: [],
  handoff: null,
});
const windowRequests = signal(0);

mount(() => (
  <Window id="notifications-fixture" title="Notifications fixture">
    {() => (
      <>
        <AgentNotifications
          inbox={inbox}
          onOpenWindow={() => windowRequests.set(windowRequests() + 1)}
        />
        <Text>{() => `Window requests: ${windowRequests()}`}</Text>
      </>
    )}
  </Window>
));
