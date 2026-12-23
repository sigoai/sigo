import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { getKeyboardLayout } from "../keyboard/keyboard-layout.ts";
import { startShortcuts, useShortcut } from "../keyboard/shortcuts.ts";
import { ShortcutDiagnostic } from "./shortcut-diagnostic.tsx";

test("active shortcut test displays only the current press, clears on blur, and does not save", () => {
  const stop = startShortcuts(undefined);
  const before = JSON.stringify(
    Object.keys(localStorage)
      .sort()
      .map((key) => [key, localStorage.getItem(key)]),
  );
  try {
    render(<ShortcutDiagnostic />);
    fireEvent.click(screen.getByRole("button", { name: "Test shortcut" }));
    const area = screen.getByRole("button", { name: "Test area" });
    expect(area).toHaveFocus();
    fireEvent.keyDown(area, { key: "F", code: "KeyF", ctrlKey: true, shiftKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("Search terminal");
    expect(screen.getByRole("status")).toHaveTextContent("Unavailable now");
    act(() => screen.getByRole("button", { name: "Close test" }).focus());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    act(() => area.focus());
    fireEvent.keyDown(area, { key: "x", code: "KeyX" });
    expect(screen.getByRole("status")).toHaveTextContent("Ordinary character");
    expect(screen.getByRole("status")).not.toHaveTextContent("x");
    fireEvent.click(screen.getByRole("button", { name: "Close test" }));
    expect(screen.getByRole("button", { name: "Test shortcut" })).toHaveFocus();
    expect(
      JSON.stringify(
        Object.keys(localStorage)
          .sort()
          .map((key) => [key, localStorage.getItem(key)]),
      ),
    ).toBe(before);
  } finally {
    stop();
  }
});

test("desktop trusted layout identifies Command+B sidebar action without executing it", async () => {
  const userAgent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
  const source = new EventTarget();
  Object.defineProperty(source, "getLayoutMap", {
    value: async () =>
      new Map([
        ["KeyB", "b"],
        ["BracketLeft", "["],
      ]),
  });
  Object.defineProperty(navigator, "keyboard", { value: source, configurable: true });
  const stop = startShortcuts({
    shortcuts: {
      sync: async () => {},
      result: async () => {},
      onCommand: () => () => {},
    },
  });
  try {
    render(<ShortcutDiagnostic />);
    await waitFor(() => expect(getKeyboardLayout()?.get("KeyB")).toBe("b"));
    fireEvent.click(screen.getByRole("button", { name: "Test shortcut" }));
    fireEvent.change(screen.getByLabelText("Preview context"), { target: { value: "workbench" } });
    const area = screen.getByRole("button", { name: "Test area" });
    area.focus();
    fireEvent.keyDown(area, { key: "b", code: "KeyB", metaKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("Collapse sidebar");
    expect(screen.getByRole("status")).toHaveTextContent("Unavailable now");
    fireEvent.keyDown(area, { key: "∫", code: "KeyB", metaKey: true, altKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("Toggle right panel");
    expect(screen.getByRole("status")).toHaveTextContent("Unavailable now");
    fireEvent.keyDown(area, { key: "{", code: "BracketLeft", metaKey: true, shiftKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("Previous terminal or split");
    expect(screen.getByRole("status")).toHaveTextContent("Unavailable now");
    fireEvent.keyDown(area, { key: "Tab", code: "Tab", ctrlKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("Next terminal or split");
  } finally {
    stop();
    Reflect.deleteProperty(navigator, "keyboard");
    userAgent.mockRestore();
  }
});

test("web find-in-page belongs to browser in workbench/output and to app in terminal input", () => {
  const userAgent = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue("Mozilla/5.0 Macintosh Chrome/130.0");
  const stop = startShortcuts(undefined);
  const search = vi.fn();
  function Screen() {
    useShortcut("terminal-search", search);
    return <ShortcutDiagnostic />;
  }
  try {
    render(<Screen />);
    fireEvent.click(screen.getByRole("button", { name: "Test shortcut" }));
    const area = screen.getByRole("button", { name: "Test area" });
    fireEvent.keyDown(area, { key: "f", code: "KeyF", metaKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("App: Search terminal");
    expect(screen.getByRole("status")).toHaveTextContent("Available now");
    fireEvent.change(screen.getByLabelText("Preview context"), { target: { value: "workbench" } });
    act(() => area.focus());
    fireEvent.keyDown(area, { key: "f", code: "KeyF", metaKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("Host: browser Find in page");
    expect(search).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Preview context"), { target: { value: "output" } });
    act(() => area.focus());
    fireEvent.keyDown(area, { key: "f", code: "KeyF", metaKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("Host: browser Find in page");
    expect(search).not.toHaveBeenCalled();
  } finally {
    stop();
    userAgent.mockRestore();
  }
});

test("unavailable Chromium split does not infer browser ownership in terminal input", () => {
  const userAgent = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue("Mozilla/5.0 Windows Chrome/130.0");
  const stop = startShortcuts(undefined);
  try {
    render(<ShortcutDiagnostic />);
    fireEvent.click(screen.getByRole("button", { name: "Test shortcut" }));
    const area = screen.getByRole("button", { name: "Test area" });
    const chord = { key: "O", code: "KeyO", ctrlKey: true, shiftKey: true };
    fireEvent.keyDown(area, chord);
    expect(screen.getByRole("status")).toHaveTextContent("App: Split right");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Unavailable now; not consumed, downstream owner unconfirmed",
    );
    expect(screen.getByRole("status")).not.toHaveTextContent("Bookmark Manager");
    fireEvent.change(screen.getByLabelText("Preview context"), { target: { value: "workbench" } });
    act(() => area.focus());
    fireEvent.keyDown(area, chord);
    expect(screen.getByRole("status")).toHaveTextContent("Host: browser Bookmark Manager");
  } finally {
    stop();
    userAgent.mockRestore();
  }
});

test("web output diagnostic does not report terminal-input pass-through rules as passed to terminal", () => {
  const userAgent = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue("Mozilla/5.0 Macintosh Chrome/130.0");
  const key = "sigo:keyboard:web:macos";
  const previous = localStorage.getItem(key);
  localStorage.setItem(
    key,
    JSON.stringify({
      version: 3,
      host: "web",
      platform: "macos",
      autoCopy: false,
      bindings: [
        {
          action: "terminal-search",
          scope: "terminal",
          kind: "terminal",
          triggers: [{ kind: "named", key: "F8", modifiers: ["Control", "Shift"] }],
        },
      ],
    }),
  );
  const stop = startShortcuts(undefined);
  try {
    render(<ShortcutDiagnostic />);
    fireEvent.click(screen.getByRole("button", { name: "Test shortcut" }));
    const area = screen.getByRole("button", { name: "Test area" });
    const chord = { key: "F8", code: "F8", ctrlKey: true, shiftKey: true };
    fireEvent.keyDown(area, chord);
    expect(screen.getByRole("status")).toHaveTextContent("Terminal input · Passed to terminal");
    fireEvent.change(screen.getByLabelText("Preview context"), { target: { value: "output" } });
    act(() => area.focus());
    fireEvent.keyDown(area, chord);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Terminal output · Unmatched; owner unconfirmed",
    );
  } finally {
    stop();
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
    userAgent.mockRestore();
  }
});
