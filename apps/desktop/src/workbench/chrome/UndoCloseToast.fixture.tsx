import { mount, setColorScheme, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { LayoutShellSnapshot, UndoToastVm } from "sigo-native";

import { makeFixtureLayoutSnapshot } from "../../shell/fixture-snapshots.ts";
import { UndoCloseToast } from "./UndoCloseToast.tsx";

export const FIXTURE_BOARD = "MainUndoClose";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { undo: "offer" },
  { undo: "several" },
  { undo: "space" },
  { undo: "fallback" },
  { undo: "partial" },
  { undo: "failed" },
  { undo: "stuck" },
] as const;

type UndoVariant = (typeof FIXTURE_STATES)[number]["undo"];

const TOAST_BY_VARIANT: Readonly<Record<UndoVariant, UndoToastVm>> = {
  offer: {
    visible: true,
    seq: 1,
    variant: "offer",
    text: "Closed zsh",
    detail: "",
    canUndo: true,
  },
  several: {
    visible: true,
    seq: 2,
    variant: "several",
    text: "Closed 3 terminals",
    detail: "",
    canUndo: true,
  },
  space: {
    visible: true,
    seq: 6,
    variant: "space",
    text: "Closed sigo and its 3 agents",
    detail: "",
    canUndo: true,
  },
  fallback: {
    visible: true,
    seq: 3,
    variant: "fallback",
    text: "zsh is open again, on its own",
    detail: "The split it was in is gone.",
    canUndo: false,
  },
  partial: {
    visible: true,
    seq: 4,
    variant: "partial",
    text: "2 terminals are open again",
    detail: "One had ended.",
    canUndo: false,
  },
  failed: {
    visible: true,
    seq: 5,
    variant: "failed",
    text: "zsh could not be opened again",
    detail: "It has ended in the meantime.",
    canUndo: false,
  },
  stuck: {
    visible: true,
    seq: 7,
    variant: "stuck",
    text: "Could not end 1 program",
    detail: "It may still run.",
    canUndo: false,
  },
};

async function readBoot(): Promise<{ theme: "dark" | "light"; undo: UndoVariant }> {
  try {
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const rawState = await Storage.getItem("sigo_fixture_state");
    const theme: "dark" | "light" = rawTheme === "light" ? "light" : "dark";
    const parsed = rawState ? (JSON.parse(rawState) as Record<string, unknown>) : {};
    const undo = (
      typeof parsed["undo"] === "string" && parsed["undo"] in TOAST_BY_VARIANT
        ? parsed["undo"]
        : "offer"
    ) as UndoVariant;
    return { theme, undo };
  } catch {
    return { theme: "dark", undo: "offer" };
  }
}

const boot = await readBoot();
setColorScheme(boot.theme);

const base = makeFixtureLayoutSnapshot(boot.theme, false, false, true);
const layout = signal<LayoutShellSnapshot>({
  ...base,
  undoToast: TOAST_BY_VARIANT[boot.undo],
});

function FixtureApp() {
  return (
    <Window id="fixture" title="MainUndoClose Fixture" defaultSize={FIXTURE_SIZE}>
      <View class="relative flex-1 bg-surface-ground">
        <UndoCloseToast layout={layout} />
      </View>
    </Window>
  );
}

mount(FixtureApp);
