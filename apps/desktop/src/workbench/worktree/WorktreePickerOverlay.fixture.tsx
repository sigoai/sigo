import { mount, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { LayoutShellSnapshot, WorktreeEntryVm } from "sigo-native";

import {
  makeFixtureLayoutSnapshot,
  makeFixtureSidebarSpaces,
} from "../../shell/fixture-snapshots.ts";
import { WorktreePickerOverlay } from "./WorktreePickerOverlay.tsx";

export const FIXTURE_BOARD = "DeskWorktrees";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
// `new`, `taken` and `creating` need a name typed first.
export const FIXTURE_STATES = [
  { mode: "blank" },
  { mode: "open" },
  { mode: "noMatch" },
  { mode: "none" },
] as const;

async function readBoot(): Promise<{ theme: "dark" | "light"; mode: string }> {
  const theme = (await Storage.getItem("sigo_fixture_theme")) === "light" ? "light" : "dark";
  const raw = await Storage.getItem("sigo_fixture_state");
  const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  return { theme, mode: typeof parsed["mode"] === "string" ? parsed["mode"] : "blank" };
}

const boot = await readBoot();
setColorScheme(boot.theme);

function entry(branch: string, path: string, over: Partial<WorktreeEntryVm> = {}): WorktreeEntryVm {
  return { path, branch, head: "abc1234", spaceId: "", spaceName: "", isMain: false, ...over };
}

const MAIN = entry("feat/sigo-13", "/Users/dev/Code/sigo", {
  isMain: true,
  spaceId: "sp-1",
  spaceName: "sigo",
});
const ALL: readonly WorktreeEntryVm[] = [
  MAIN,
  entry("feat/inbox", "/Users/dev/Code/sigo.worktrees/feat+inbox"),
  entry("fix/terminal-shortcuts", "/Users/dev/Code/sigo.worktrees/fix+terminal-shortcuts"),
  entry(
    "docs/how-chat-catches-up-after-a-long-time-without-a-connection",
    "/Users/dev/Code/sigo.worktrees/docs+how-chat-catches-up-after-a-long-time-without-a-connection",
  ),
];

const lists = ["open", "noMatch", "none"].includes(boot.mode);
const known = boot.mode === "none" ? [MAIN] : ALL;
const matching = (query: string) => known.filter(({ branch }) => branch.includes(query));
const query = boot.mode === "noMatch" ? "fix/sidebar-folders" : "";
const lastIntent = signal("");
const layout = signal<LayoutShellSnapshot>({
  ...makeFixtureLayoutSnapshot(boot.theme, false, false, true),
  worktreePicker: {
    open: true,
    mode: lists ? "open" : "new",
    loading: false,
    query,
    error: "",
    sourceCommonDir: "/Users/dev/Code/sigo/.git",
    sourceCheckout: MAIN.path,
    entries: matching(query),
  },
});
const base = makeFixtureSidebarSpaces();
const spaces = signal({
  ...base,
  computers: base.computers.map((computer) => Object.assign({}, computer, { name: "MacBook Pro" })),
});

function change(picker: Partial<LayoutShellSnapshot["worktreePicker"]>) {
  layout.update((now) => ({ ...now, worktreePicker: { ...now.worktreePicker, ...picker } }));
}

async function dispatch(intent: Record<string, unknown>): Promise<void> {
  lastIntent.set(JSON.stringify(intent));
  if (intent["type"] === "filterWorktrees") {
    const next = String(intent["query"]);
    change({ query: next, entries: matching(next) });
  } else if (intent["type"] === "setWorktreePickerMode") {
    change({ mode: String(intent["mode"]) });
  } else if (intent["type"] === "closeWorktreePicker") {
    change({ open: false });
  } else if (intent["type"] === "enterWorktreeBranch" && boot.mode === "creating") {
    await new Promise<void>(() => {});
  }
}

function FixtureApp() {
  return (
    <Window id="fixture" title="DeskWorktrees Fixture" defaultSize={FIXTURE_SIZE}>
      <View class="relative flex-1 bg-surface-ground">
        <Text testID="fixture-intent">{`intent:${lastIntent()}`}</Text>
        <WorktreePickerOverlay layout={layout} sidebarSpaces={spaces} onDispatchIntent={dispatch} />
      </View>
    </Window>
  );
}

mount(FixtureApp);
