import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { InboxSnapshotVm } from "sigo-native";

import { InboxPanel } from "./InboxPanel.tsx";

function initialInbox(): InboxSnapshotVm {
  return {
    connected: true,
    inboxCollapsed: false,
    needsYouCount: 2,
    hasFallback: false,
    fallback: [],
    groups: [
      { label: "Needs you", count: 2, collapsed: false },
      { label: "In progress", count: 1, collapsed: false },
      { label: "Done", count: 1, collapsed: false },
    ],
    entries: [
      {
        environmentId: "env-local",
        coreId: "core-1",
        terminalId: "t1",
        group: "Needs you",
        state: "Needs you",
        title: "desk-ask",
        agent: "claude",
        kind: "question",
        cwd: "/repo",
        parentTerminalId: "",
        depth: 0,
        unread: true,
        muted: false,
        snoozed: false,
        pinned: false,
        since: 2000,
        turn: 2,
      },
      {
        environmentId: "env-local",
        coreId: "core-1",
        terminalId: "t2",
        group: "Needs you",
        state: "Needs you",
        title: "desk-review",
        agent: "codex",
        kind: "question",
        cwd: "/repo",
        parentTerminalId: "",
        depth: 0,
        unread: true,
        muted: false,
        snoozed: false,
        pinned: false,
        since: 1000,
        turn: 1,
      },
      {
        environmentId: "env-local",
        coreId: "core-1",
        terminalId: "t3",
        group: "In progress",
        state: "In progress",
        title: "build",
        agent: "claude",
        kind: "",
        cwd: "/repo",
        parentTerminalId: "",
        depth: 0,
        unread: true,
        muted: false,
        snoozed: false,
        pinned: false,
        since: 1500,
        turn: 1,
      },
      {
        environmentId: "env-local",
        coreId: "core-1",
        terminalId: "t4",
        group: "In progress",
        state: "In progress",
        title: "helper-subagent",
        agent: "claude",
        kind: "",
        cwd: "/repo",
        parentTerminalId: "t3",
        depth: 1,
        unread: true,
        muted: false,
        snoozed: false,
        pinned: false,
        since: 1600,
        turn: 1,
      },
      {
        environmentId: "env-local",
        coreId: "core-1",
        terminalId: "t5",
        group: "Done",
        state: "Done",
        title: "shipped",
        agent: "claude",
        kind: "",
        cwd: "/repo",
        parentTerminalId: "",
        depth: 0,
        unread: false,
        muted: false,
        snoozed: false,
        pinned: false,
        since: 900,
        turn: 1,
      },
    ],
    handoffActive: false,
    handoffTerminalId: "",
    handoffTitle: "",
    handoffLeftAt: 0,
    handoffExpiresAt: 0,
    revision: 1,
  };
}

const inboxState = signal<InboxSnapshotVm>(initialInbox());
const lastAction = signal<string>("none");

mount(() => (
  <Window id="inbox-fixture" title="Inbox Panel Fixture">
    {() => (
      <View class="flex-1 gap-2 p-4">
        <Text testID="fixture-last-action">{() => `Action: ${lastAction()}`}</Text>
        <InboxPanel
          inbox={inboxState}
          onNextNeedsYou={() => {
            lastAction.set("next:t1");
          }}
          onOpenEntry={(_coreId, terminalId) => {
            lastAction.set(`open:${terminalId}`);
          }}
          onToggleCollapsed={() => {
            const current = inboxState();
            inboxState.set({
              ...current,
              inboxCollapsed: !current.inboxCollapsed,
              revision: current.revision + 1,
            });
          }}
          onToggleGroup={(group) => {
            const current = inboxState();
            inboxState.set({
              ...current,
              groups: current.groups.map((g) =>
                g.label === group ? { ...g, collapsed: !g.collapsed } : g,
              ),
              revision: current.revision + 1,
            });
          }}
        />
      </View>
    )}
  </Window>
));
