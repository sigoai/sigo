function longChange(path: string, status: "A" | "M", added: number, removed = 0) {
  const cut = path.lastIndexOf("/");
  return {
    path,
    name: path.slice(cut + 1),
    dir: path.slice(0, Math.max(cut, 0)),
    status,
    untracked: status === "A",
    added,
    removed,
    binary: false,
    liveAgent: null,
  };
}

/** As many files, names and lines as a branch gets (`files=long`). */
export const LONG_CHANGES = [
  longChange(
    "apps/desktop/src/terminal/fixtures/recordings/terminal-session-with-scrollback-and-resize.fixture.json",
    "A",
    12_408,
  ),
  longChange(
    "apps/desktop/src/workbench/panes/focus/pane-focus-ring-when-the-window-is-in-the-background.test.tsx",
    "A",
    318,
  ),
  longChange("apps/web/src/features/workbench/workbench-layout.tsx", "M", 18, 1),
  longChange("tooling/tests/desktop-native-computer-update-and-restart.spec.ts", "A", 246),
  longChange("docs/design/decisions/0195-files-and-agents-read-at-a-glance.md", "A", 96),
  longChange("package.json", "M", 5),
  ...Array.from({ length: 26 }, (_, index) =>
    longChange(`apps/desktop/src/sidebar/sidebar-agent-groups-${index}.test.ts`, "M", 31 + index),
  ),
];
