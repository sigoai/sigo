import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { InboxEntrySliceVm, InboxTarget, SidebarInboxSliceVm } from "sigo-native";

import { Button, getLastPopupMenuSnapshot, selectLastPopupMenuItem } from "../ui/index.ts";
import { inboxTargetKey } from "./inbox-target.ts";
import { InboxPanel } from "./InboxPanel.tsx";

function row(
  over: Partial<InboxEntrySliceVm> & Pick<InboxEntrySliceVm, "target" | "title" | "state">,
): InboxEntrySliceVm {
  return {
    botAvatar: null,
    computerName: "MacBook Pro",
    computerOffline: false,
    spaceName: "",
    group: over.state,
    agent: "",
    kind: "",
    message: null,
    progress: null,
    cwd: "/repo",
    parentCoreId: null,
    parentTerminalId: null,
    depth: 0,
    unread: true,
    muted: false,
    snoozed: false,
    pinned: false,
    since: 1000,
    turn: 1,
    request: null,
    permission: null,
    ...over,
  };
}

function terminal(terminalId: string): InboxTarget {
  return { kind: "terminal", environmentId: "env-local", coreId: "core-1", terminalId };
}

function botTask(taskId: string): InboxTarget {
  return { kind: "botTask", environmentId: "env-local", botId: "iris", taskId };
}

function initialInbox(): SidebarInboxSliceVm {
  return {
    connected: true,
    inboxCollapsed: false,
    needsYouCount: 3,
    fallback: [
      {
        environmentId: "env-remote",
        computerName: "vps-tokyo",
        computerOffline: false,
        terminals: [
          {
            target: {
              kind: "terminal",
              environmentId: "env-remote",
              coreId: "core-2",
              terminalId: "t-shell",
            },
            title: "deploy-shell",
          },
        ],
      },
    ],
    groups: [
      { label: "Needs you", count: 3, collapsed: false },
      { label: "In progress", count: 1, collapsed: false },
      { label: "Done", count: 2, collapsed: false },
    ],
    entries: [
      row({ target: terminal("t1"), title: "desk-ask", state: "Needs you", agent: "claude" }),
      row({
        target: botTask("task-ask"),
        botAvatar: { seed: 1, tone: 2 },
        spaceName: "Iris",
        title: "Guardrail approval",
        state: "Needs you",
      }),
      row({ target: terminal("t2"), title: "desk-review", state: "Needs you", agent: "codex" }),
      row({ target: terminal("t3"), title: "build", state: "In progress", agent: "claude" }),
      row({
        target: terminal("t4"),
        title: "helper-subagent",
        state: "In progress",
        agent: "claude",
        parentCoreId: "core-1",
        parentTerminalId: "t3",
        depth: 1,
      }),
      row({
        target: terminal("t5"),
        title: "shipped",
        state: "Done",
        agent: "claude",
        unread: false,
      }),
      row({
        target: botTask("task-done"),
        botAvatar: { seed: 1, tone: 2 },
        spaceName: "Iris",
        title: "Weekly report",
        state: "Done",
      }),
    ],
    approvals: [],
    handoff: null,
  };
}

const inboxState = signal<SidebarInboxSliceVm>(initialInbox());
const lastAction = signal<string>("none");
const menu = signal("");

mount(() => (
  <Window id="inbox-fixture" title="Inbox Panel Fixture">
    {() => (
      <View class="flex-1 gap-2 p-4">
        <Text testID="fixture-last-action">{() => `Action: ${lastAction()}`}</Text>
        <Text testID="fixture-menu">{() => `Menu: ${menu()}`}</Text>
        <Button
          testID="fixture-read-menu"
          label="Read menu"
          onPress={() => {
            menu.set(
              getLastPopupMenuSnapshot()
                .items.map((item) => item.id ?? "")
                .join(","),
            );
          }}
        />
        <Button
          testID="fixture-pick-read"
          label="Pick read"
          onPress={() => selectLastPopupMenuItem("inbox-read")}
        />
        <InboxPanel
          inbox={inboxState}
          onNextNeedsYou={() => {
            lastAction.set("next:t1");
          }}
          skipNativePopup={true}
          onOpenEntry={(target) => {
            lastAction.set(`open:${inboxTargetKey(target)}`);
          }}
          onMarkBotTaskRead={(target) => {
            lastAction.set(`read:${inboxTargetKey(target)}`);
          }}
          onToggleCollapsed={() => {
            const current = inboxState();
            inboxState.set({
              ...current,
              inboxCollapsed: !current.inboxCollapsed,
            });
          }}
          onToggleGroup={(group) => {
            const current = inboxState();
            const groups = [];
            for (const item of current.groups) {
              groups.push(item.label === group ? { ...item, collapsed: !item.collapsed } : item);
            }
            inboxState.set({ ...current, groups });
          }}
        />
      </View>
    )}
  </Window>
));
