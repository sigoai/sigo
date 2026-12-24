import type { ShortcutId } from "@sigo/keymap";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { startShortcuts, useShortcut } from "./shortcuts.ts";

// The whole key path on the Web: a press on an element, and the Command that runs from it.

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0.0.0 Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Safari/537.36";

const IDS = [
  "new-tab",
  "close-pane",
  "select-tab-2",
  "focus-pane-left",
  "split-right",
  "command-palette",
  "toggle-scratch",
  "toggle-files",
  "toggle-pane-zoom",
  "open-scratch-as-pane",
  "next-attention",
] as const satisfies readonly ShortcutId[];

let ran: ShortcutId[] = [];
let stop: (() => void) | undefined;

beforeEach(() => {
  ran = [];
});
afterEach(() => {
  stop?.();
  vi.restoreAllMocks();
});

function Registration({ id }: { id: ShortcutId }) {
  useShortcut(id, () => {
    ran.push(id);
  });
  return null;
}

function openPage(userAgent: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  stop = startShortcuts();
  render(
    <>
      {IDS.map((id) => (
        <Registration key={id} id={id} />
      ))}
      <main tabIndex={-1} aria-label="Page">
        <input aria-label="Name" />
        <div data-terminal-input-active="">
          <textarea aria-label="Terminal input" />
        </div>
        <div data-slot="chat-composer">
          <textarea aria-label="Message" />
        </div>
      </main>
      <div role="dialog" data-slot="scratch-sheet">
        <button type="button">In Scratch</button>
        <div data-terminal-input-active="">
          <textarea aria-label="Scratch input" />
        </div>
      </div>
      <div role="dialog" data-slot="terminal-peek" tabIndex={-1} aria-label="Peek">
        <button type="button">In Peek</button>
        <div data-terminal-input-active="">
          <textarea aria-label="Peek input" />
        </div>
      </div>
      <div role="dialog" aria-label="Rename">
        <button type="button">In a dialog</button>
        <input aria-label="New name" />
      </div>
      <div role="menu">
        <button type="button">In a menu</button>
      </div>
    </>,
  );
}

const macKeys = {
  "new-tab": { key: "†", code: "KeyT", metaKey: true, altKey: true },
  "close-pane": { key: "≈", code: "KeyX", metaKey: true, altKey: true },
  "select-tab-2": { key: "™", code: "Digit2", metaKey: true, altKey: true },
  "focus-pane-left": { key: "ArrowLeft", code: "ArrowLeft", metaKey: true, ctrlKey: true },
  "split-right": { key: "d", code: "KeyD", metaKey: true },
  "command-palette": { key: "k", code: "KeyK", metaKey: true },
  "toggle-scratch": { key: "j", code: "KeyJ", metaKey: true },
  "toggle-files": { key: "e", code: "KeyE", metaKey: true, shiftKey: true },
  "toggle-pane-zoom": { key: "Enter", code: "Enter", metaKey: true, shiftKey: true },
  "open-scratch-as-pane": { key: "Enter", code: "Enter", metaKey: true },
} as const;

/** Presses every key on the element, and returns what ran. */
function pressAll(name: string, keys: Readonly<Record<string, object>> = macKeys) {
  const target = screen.getByLabelText(name, { selector: "main, input, textarea, div" });
  return pressOn(target, keys);
}
function pressOn(target: HTMLElement, keys: Readonly<Record<string, object>>) {
  target.focus();
  ran = [];
  for (const press of Object.values(keys)) {
    fireEvent.keyDown(target, press);
    fireEvent.keyUp(target, press);
  }
  return ran;
}

const TABS_AND_PANES = [
  "new-tab",
  "close-pane",
  "select-tab-2",
  "focus-pane-left",
  "split-right",
  "command-palette",
];

test("tab, pane and palette keys work from the page and from a terminal", () => {
  openPage(MAC);
  expect(pressAll("Page")).toEqual([...TABS_AND_PANES, "toggle-scratch", "toggle-files"]);
  expect(pressAll("Terminal input")).toEqual([
    ...TABS_AND_PANES,
    "toggle-scratch",
    "toggle-files",
    "toggle-pane-zoom",
  ]);
});

test("the Chat composer keeps its text, and gives tab, pane and palette keys to the workbench", () => {
  openPage(MAC);
  expect(pressAll("Message")).toEqual(TABS_AND_PANES);
});

test("on Windows the Chat composer keeps the keys that select and delete text", () => {
  openPage(WINDOWS);
  const shift = { ctrlKey: true, shiftKey: true };
  const keys = {
    newTab: { key: "H", code: "KeyH", ...shift },
    tab: { key: "@", code: "Digit2", ...shift },
    close: { key: "Backspace", code: "Backspace", ...shift },
    left: { key: "ArrowLeft", code: "ArrowLeft", ...shift },
  };
  expect(pressAll("Message", keys)).toEqual(["new-tab", "select-tab-2"]);
  expect(pressAll("Terminal input", keys)).toEqual([
    "new-tab",
    "select-tab-2",
    "close-pane",
    "focus-pane-left",
  ]);
});

test("an ordinary text field gives up only the palette key, and a dialog or menu gives up none", () => {
  openPage(MAC);
  expect(pressAll("Name")).toEqual(["command-palette"]);
  expect(pressAll("New name")).toEqual([]);
  expect(pressOn(screen.getByText("In a dialog"), macKeys)).toEqual([]);
  expect(pressOn(screen.getByText("In a menu"), macKeys)).toEqual([]);
});

test("Scratch has keys of its own, and Peek leaves the workbench behind it alone", () => {
  openPage(MAC);
  expect(pressOn(screen.getByText("In Scratch"), macKeys)).toEqual([
    "command-palette",
    "toggle-scratch",
    "toggle-files",
    "toggle-pane-zoom",
    "open-scratch-as-pane",
  ]);
  // Its terminal must not close or split the pane that Scratch covers.
  expect(pressAll("Scratch input")).toEqual([
    "command-palette",
    "toggle-scratch",
    "toggle-files",
    "toggle-pane-zoom",
    "open-scratch-as-pane",
  ]);
  expect(pressOn(screen.getByText("In Peek"), macKeys)).toEqual([
    "command-palette",
    "toggle-scratch",
  ]);
});

test("on Windows, tab and pane keys in a terminal over the panes run nothing and reach no program", () => {
  openPage(WINDOWS);
  const shift = { ctrlKey: true, shiftKey: true };
  const blocked = [
    { key: "ArrowLeft", code: "ArrowLeft", ...shift },
    { key: "Backspace", code: "Backspace", ...shift },
  ];
  for (const name of ["Scratch input", "Peek input"]) {
    const field = screen.getByLabelText(name);
    field.focus();
    const reached = vi.fn();
    field.addEventListener("keydown", reached);
    for (const press of blocked) {
      fireEvent.keyDown(field, press);
      fireEvent.keyDown(field, { ...press, repeat: true });
      fireEvent.keyUp(field, press);
    }
    expect(reached).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "ArrowLeft", code: "ArrowLeft", ctrlKey: true });
    expect(reached).toHaveBeenCalledOnce();
  }
  expect(ran).toEqual([]);
});

test("a key that belongs to an input method runs nothing", () => {
  openPage(MAC);
  for (const name of ["Page", "Message", "Terminal input", "Name"]) {
    const composing = Object.fromEntries(
      Object.entries(macKeys).map(([id, press]) => [id, { ...press, isComposing: true }]),
    );
    expect(pressAll(name, composing)).toEqual([]);
    const processed = Object.fromEntries(
      Object.entries(macKeys).map(([id, press]) => [id, { ...press, keyCode: 229 }]),
    );
    expect(pressAll(name, processed)).toEqual([]);
  }
});
