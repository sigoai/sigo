import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { SidebarInboxSliceVm } from "sigo-native";

import {
  Button,
  getLastPopupMenuSnapshot,
  selectLastPopupMenuItem,
  stepBrailleClockForTest,
} from "../ui/index.ts";
import { inboxTargetId } from "./inbox-target.ts";
import { InboxPanel } from "./InboxPanel.tsx";

const NOW_MS = 1_750_000_000_000;

function makeInitialSlice(): SidebarInboxSliceVm {
  return {
    connected: true,
    inboxCollapsed: false,
    needsYouCount: 2,
    fallback: [],
    // Intentionally supply out-of-order groups to prove InboxPanel enforces canonical order.
    groups: [
      { label: "Snoozed", count: 1, collapsed: true },
      { label: "Idle", count: 1, collapsed: false },
      { label: "In progress", count: 2, collapsed: false },
      { label: "Done", count: 1, collapsed: false },
      { label: "Needs you", count: 2, collapsed: true },
      { label: "Pinned", count: 1, collapsed: false },
    ],
    entries: [
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-pin",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "sigo",
        group: "Pinned",
        state: "Done",
        title: "Pinned release checklist",
        agent: "claude",
        kind: "",
        message: null,
        progress: null,
        cwd: "/Users/dev/sigo",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: false,
        muted: false,
        snoozed: false,
        pinned: true,
        since: NOW_MS - 3 * 60_000,
        turn: 1,
        request: null,
        permission: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-needs",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "sigo",
        group: "Needs you",
        state: "Needs you",
        title: "Approve migration plan",
        agent: "claude",
        kind: "question",
        message: null,
        progress: null,
        cwd: "/Users/dev/sigo",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: true,
        muted: false,
        snoozed: false,
        pinned: false,
        since: NOW_MS - 4 * 60_000,
        turn: 2,
        request: null,
        permission: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-tokyo",
          coreId: "core-2",
          terminalId: "t-err",
        },
        botAvatar: null,
        computerName: "vps-tokyo",
        computerOffline: false,
        spaceName: "service-api",
        group: "Needs you",
        state: "Error",
        title: "Build failed on CI",
        agent: "codex",
        kind: "",
        message: null,
        progress: null,
        cwd: "/srv/service-api",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: true,
        muted: true,
        snoozed: false,
        pinned: false,
        since: NOW_MS - 8 * 60_000,
        turn: 1,
        request: null,
        permission: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-done",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "sigo",
        group: "Done",
        state: "Done",
        title: "Audit terminal shortcuts",
        agent: "claude",
        kind: "",
        message: null,
        progress: null,
        cwd: "/Users/dev/sigo",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: true,
        muted: false,
        snoozed: false,
        pinned: false,
        since: NOW_MS - 60 * 60_000,
        turn: 1,
        request: null,
        permission: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-work",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "edgex-web",
        group: "In progress",
        state: "In progress",
        title: "Review MR 769",
        agent: "codex",
        kind: "",
        message: null,
        progress: null,
        cwd: "/Users/dev/edgex-web",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: false,
        muted: false,
        snoozed: false,
        pinned: false,
        since: NOW_MS - 6 * 60_000,
        turn: 3,
        request: null,
        permission: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-helper",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "edgex-web",
        group: "In progress",
        state: "In progress",
        title: "Run e2e regression",
        agent: "codex",
        kind: "",
        message: null,
        progress: null,
        cwd: "/Users/dev/edgex-web",
        parentCoreId: "core-1",
        parentTerminalId: "t-work",
        depth: 1,
        unread: false,
        muted: false,
        snoozed: false,
        pinned: false,
        since: NOW_MS - 2 * 60_000,
        turn: 1,
        request: null,
        permission: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-idle",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "acme",
        group: "Idle",
        state: "Idle",
        title: "Check GitHub Runner",
        agent: "claude",
        kind: "",
        message: null,
        progress: null,
        cwd: "/Users/dev/acme",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: false,
        muted: false,
        snoozed: false,
        pinned: false,
        since: NOW_MS - 60 * 60_000,
        turn: 1,
        request: null,
        permission: null,
      },
      {
        target: {
          kind: "terminal",
          environmentId: "env-local",
          coreId: "core-1",
          terminalId: "t-snoozed",
        },
        botAvatar: null,
        computerName: "MacBook Pro",
        computerOffline: false,
        spaceName: "sigo",
        group: "Snoozed",
        state: "Needs you",
        title: "Later reminder",
        agent: "claude",
        kind: "",
        message: null,
        progress: null,
        cwd: "/Users/dev/sigo",
        parentCoreId: null,
        parentTerminalId: null,
        depth: 0,
        unread: true,
        muted: false,
        snoozed: true,
        pinned: false,
        since: NOW_MS - 15 * 60_000,
        turn: 1,
        request: null,
        permission: null,
      },
    ],
    approvals: [],
    handoff: null,
  };
}

const slice = signal<SidebarInboxSliceVm>(makeInitialSlice());
const reducedMotionMode = signal(false);
const lastAction = signal("none");
const menuProbeText = signal("menu:none");

function refreshMenuProbe() {
  const snap = getLastPopupMenuSnapshot();
  const ids = snap.items.map((item) => item.id ?? item.label ?? "");
  menuProbeText.set(`menu:${snap.menuId ?? "none"}:[${ids.join(",")}]`);
}

mount(() => (
  <Window
    id="inbox-section-fixture"
    title="Inbox Section Fixture"
    defaultSize={{ width: 320, height: 720 }}
  >
    {() => (
      <View class="flex-1 flex-col gap-2 p-2 bg-surface-ground">
        <Text testID="inbox-last-action" class="text-(--text-caption) text-fg-muted">
          {() => `Action: ${lastAction()}`}
        </Text>
        <Text testID="inbox-menu-probe" class="text-(--text-caption) text-fg-muted">
          {() => menuProbeText()}
        </Text>
        <View class="flex-row flex-wrap gap-1">
          <Button
            testID="btn-read-menu"
            size="sm"
            label="Read menu"
            onPress={() => refreshMenuProbe()}
          />
          <Button
            testID="btn-pick-snooze"
            size="sm"
            label="Pick snooze"
            onPress={() => {
              selectLastPopupMenuItem("inbox-snooze");
              refreshMenuProbe();
            }}
          />
          <Button
            testID="btn-step-braille"
            size="sm"
            label="Tick spinner"
            onPress={() => stepBrailleClockForTest()}
          />
          <Button
            testID="btn-toggle-rm"
            size="sm"
            label="Toggle RM"
            onPress={() => reducedMotionMode.set(!reducedMotionMode())}
          />
          <Button
            testID="btn-update-entry"
            size="sm"
            label="Mark done"
            onPress={() => {
              const cur = slice();
              const nextEntries = [];
              for (const e of cur.entries) {
                nextEntries.push(
                  inboxTargetId(e.target) === "t-work" ? { ...e, state: "Done" } : e,
                );
              }
              slice.set({
                ...cur,
                entries: nextEntries,
              });
            }}
          />
        </View>
        <View class="flex-1 overflow-hidden">
          <InboxPanel
            inbox={slice}
            nowMs={NOW_MS}
            reducedMotionOverride={reducedMotionMode()}
            skipNativePopup={true}
            onNextNeedsYou={() => lastAction.set("next:t-needs")}
            onOpenEntry={(target) => lastAction.set(`open:${inboxTargetId(target)}`)}
            onMarkTerminal={({ terminalId }, action) => {
              lastAction.set(`mark:${terminalId}:${action}`);
            }}
            onToggleCollapsed={() => {
              const cur = slice();
              slice.set({ ...cur, inboxCollapsed: !cur.inboxCollapsed });
            }}
            onToggleGroup={(group) => {
              const cur = slice();
              const nextGroups = [];
              for (const g of cur.groups) {
                nextGroups.push(g.label === group ? { ...g, collapsed: !g.collapsed } : g);
              }
              slice.set({
                ...cur,
                groups: nextGroups,
              });
            }}
          />
        </View>
      </View>
    )}
  </Window>
));
