import type { TabBarSliceVm, TabItemSliceVm } from "sigo-native";

const FIXTURE_TABS: readonly [
  name: string,
  program: string,
  state: Exclude<TabItemSliceVm["program"]["agentState"], undefined>,
][] = [
  ["Adapt React Native keyboard interactions", "claude", "Needs you"],
  ["Computer slowdown check", "antigravity", "Needs you"],
  ["Audit terminal shortcuts", "claude", "Done"],
  ["pnpm dev:web", "shell", null],
  ["Write the release notes for 0.42", "claude", "Idle"],
  ["Fix the flaky relay reconnect test", "codex", "In progress"],
  ["Tidy up the design review notes", "claude", "Idle"],
  ["Move the pairing page to the new dialog", "codex", "Needs you"],
  ["Update dependencies", "antigravity", "Idle"],
  ["Check the Android build", "antigravity", "In progress"],
];

/** The tabs of the board, the first `count` of them. The first is in front. */
export function makeFixtureTabBar(count = 4): TabBarSliceVm {
  const tabs = FIXTURE_TABS.slice(0, count).map(
    ([title, programKey, agentState], index): TabItemSliceVm => ({
      id: `tab-${index + 1}`,
      title,
      explicitName: null,
      active: index === 0,
      available: true,
      program: { programKey, isAgent: agentState !== null, agentState },
      unread: agentState === "Done",
      terminalIds: [`terminal-${index + 1}`],
    }),
  );
  return {
    environmentId: "local",
    coreId: "core",
    spaceId: "space-1",
    spaceName: "sigo",
    tabs,
  };
}
