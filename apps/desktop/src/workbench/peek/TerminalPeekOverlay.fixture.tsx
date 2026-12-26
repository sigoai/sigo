import { mount, setColorScheme, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { LayoutShellSnapshot } from "sigo-native";

import {
  fixtureShellSignals,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
} from "../../shell/fixture-snapshots.ts";
import { TerminalPeekOverlay } from "./TerminalPeekOverlay.tsx";

export const FIXTURE_BOARD = "TerminalPeek";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { peek: "observing" },
  { peek: "fitted" },
  { peek: "control" },
  { peek: "exited" },
  { peek: "loading" },
  { peek: "nested" },
  { peek: "menu" },
] as const;

type PeekMode = "observing" | "fitted" | "control" | "exited" | "loading" | "nested" | "menu";

async function readBoot(): Promise<{ theme: "dark" | "light"; peek: PeekMode }> {
  try {
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const rawState = await Storage.getItem("sigo_fixture_state");
    const theme: "dark" | "light" = rawTheme === "light" ? "light" : "dark";
    const parsed = rawState ? (JSON.parse(rawState) as Record<string, unknown>) : {};
    const peek = (typeof parsed["peek"] === "string" ? parsed["peek"] : "observing") as PeekMode;
    return { theme, peek };
  } catch {
    return { theme: "dark", peek: "observing" };
  }
}

const boot = await readBoot();
setColorScheme(boot.theme);

const base = makeFixtureLayoutSnapshot(boot.theme, false, true);
const shell = makeFixtureShellSnapshot(true);
const isNested = boot.peek === "nested";
const isExited = boot.peek === "exited";
const isControl = boot.peek === "control";
const isLoading = boot.peek === "loading";
const isFitted = boot.peek === "fitted";
const isMenu = boot.peek === "menu";

const layout = signal<LayoutShellSnapshot>({
  ...base,
  peek: {
    open: true,
    paneId: "p1",
    terminalId: "t2k",
    title: isNested ? "e2e shard 2" : isExited ? "Compare API docs" : "Run e2e regression",
    parentTerminalId: "t1",
    parentTitle: isNested ? "Run e2e regression" : "Review MR 769",
    agentState: isExited ? "Done" : "In progress",
    controlMode: isControl ? "Controlled" : "Observing",
    fitMode: isFitted ? "fitted" : "actual",
    boardState: boot.peek,
    terminal: isLoading
      ? { kind: "loading" }
      : isExited
        ? { kind: "exited", exitCode: 0 }
        : { kind: "ready" },
    cols: isControl ? 128 : 175,
    rows: isControl ? 38 : 54,
    menuOpen: isMenu,
    depth: isNested ? 1 : 0,
    helpers: isNested
      ? [{ terminalId: "t3h", title: "shard worker", agentState: "In progress" }]
      : [],
  },
});

function FixtureApp() {
  return (
    <Window id="fixture" title="TerminalPeek Fixture" defaultSize={FIXTURE_SIZE}>
      <View class="relative flex-1 bg-surface-ground">
        <TerminalPeekOverlay
          layout={layout}
          snapshot={fixtureShellSignals(() => shell)}
          sidebarCollapsed={() => false}
        />
      </View>
    </Window>
  );
}

mount(FixtureApp);
