import { INFO, INFO_WORDS } from "@sigo/terminal-vt/layout";
import { afterEach, expect, test, vi } from "vitest";

import { TerminalInteraction } from "./terminal-interaction.ts";
import type { TerminalScreen, TerminalWorkerCommand } from "./terminal-port.ts";

const disposals: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

function setup() {
  const commands: TerminalWorkerCommand[] = [];
  const cleared = vi.fn<() => boolean>(() => true);
  const written = vi.fn<(text: string) => Promise<void>>(async () => undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText: written } });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const nothing = () => undefined;
  const bindings = {
    PointerRules: class {
      setProgram = nothing;
      setControlled = nothing;
      reset = nothing;
      free = nothing;
      mouse = nothing;
    },
    SearchMatches: class {
      total = 0;
      active = 0;
      setQuery = nothing;
      found = nothing;
      refreshed = nothing;
      free = nothing;
    },
    TerminalSelection: class {
      clear = cleared;
      free = nothing;
    },
    maxLoadedMatches: () => 9,
    linkAt: nothing,
  };
  const options = {
    host: document.createElement("div"),
    bindings: bindings as never,
    mac: true,
    surface: {
      cellSize: () => ({ cellWidth: 8, cellHeight: 16 }),
      deviceCell: () => ({ cellWidth: 8, cellHeight: 16 }),
      place: nothing,
      showLine: nothing,
      holdPosition: nothing,
      redraw: nothing,
    },
    machine: { state: { kind: "observing" as const } },
    focused: vi.fn<() => boolean>(() => true),
    command: (command: TerminalWorkerCommand) => commands.push(command),
    type: vi.fn<(bytes: Uint8Array) => void>(),
    point: vi.fn<(bytes: Uint8Array) => void>(),
  };
  const interaction = new TerminalInteraction(options);
  disposals.push(() => interaction.dispose());
  return { interaction, commands, cleared, written, ...options };
}

function screenOf(numbering: number, output: number): TerminalScreen {
  const none = new Uint32Array(0);
  const info = new Uint32Array(INFO_WORDS);
  info[INFO.cols] = 80;
  return {
    update: { info, rows: new Uint16Array(0), cells: none, extras: none },
    top: 0,
    first: 0,
    total: 1,
    trimmed: false,
    numbering,
    output,
    images: { placements: none, offset: 0, pixels: [] },
  };
}

test("lines with new numbers end the selection and start the search again; output does not", () => {
  const { interaction, commands, cleared } = setup();
  interaction.search.open();
  interaction.search.setQuery("a");
  interaction.screen(screenOf(1, 1));
  interaction.screen(screenOf(1, 2));
  expect(cleared).not.toHaveBeenCalled();
  expect(commands).toHaveLength(1);
  interaction.screen(screenOf(2, 3));
  expect(cleared).toHaveBeenCalledOnce();
  expect(commands).toMatchObject([
    { kind: "search", query: "a", limit: 9 },
    { kind: "search", query: "a" },
  ]);
});

test("a press is typed, other reports are not, and a program copies only into a terminal in use", () => {
  const { interaction, type, point, focused, written } = setup();
  const bytes = Uint8Array.of(1);
  interaction.receive({ kind: "mouse", bytes, press: true });
  expect([type.mock.calls.length, point.mock.calls.length]).toEqual([1, 0]);
  interaction.receive({ kind: "mouse", bytes, press: false });
  expect([type.mock.calls.length, point.mock.calls.length]).toEqual([1, 1]);
  interaction.receive({ kind: "copied", text: "a" });
  focused.mockReturnValue(false);
  interaction.receive({ kind: "copied", text: "b" });
  expect(written.mock.calls).toEqual([["a"]]);
});
