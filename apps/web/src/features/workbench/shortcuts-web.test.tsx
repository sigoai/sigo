import type { DesktopShortcutSnapshot } from "@sigo/keymap/desktop-contract";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { getKeyboardLayout } from "./keyboard-layout.ts";
import { startShortcuts, useShortcut } from "./shortcuts.ts";
import { SplitRight, layoutConfirmed } from "./testing/shortcuts-helpers.tsx";

test("Web 保留侧栏的可点击入口，工作台组合不切换侧栏", () => {
  const stop = startShortcuts(undefined);
  const toggle = vi.fn();
  function Sidebar() {
    useShortcut("toggle-sidebar", toggle);
    return (
      <button type="button" onClick={toggle}>
        收起侧栏
      </button>
    );
  }
  try {
    const { getByRole } = render(<Sidebar />);
    const button = getByRole("button", { name: "收起侧栏" });
    button.focus();
    const press = { key: "B", code: "KeyB", ctrlKey: true, shiftKey: true };
    expect(fireEvent.keyDown(button, press)).toBe(true);
    expect(toggle).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

test("Web 分屏交付字符与布局映射矛盾时放行，布局变更后按字符执行", async () => {
  const source = new EventTarget();
  const read = vi.fn(async () => new Map([["KeyY", "a"]]));
  Object.defineProperty(source, "getLayoutMap", { value: read });
  Object.defineProperty(navigator, "keyboard", { value: source, configurable: true });
  const stop = startShortcuts(undefined);
  const split = vi.fn();
  try {
    const { getByLabelText } = render(<SplitRight onSplitRight={split} />);
    const terminal = getByLabelText("终端输入");
    terminal.focus();
    await waitFor(() => expect(getKeyboardLayout()?.get("KeyY")).toBe("a"));
    const press = { key: "O", code: "KeyY", ctrlKey: true, shiftKey: true };
    expect(fireEvent.keyDown(terminal, press)).toBe(true);
    expect(split).not.toHaveBeenCalled();
    read.mockResolvedValue(new Map([["KeyY", "o"]]));
    source.dispatchEvent(new Event("layoutchange"));
    await waitFor(() => expect(getKeyboardLayout()?.get("KeyY")).toBe("o"));
    expect(fireEvent.keyDown(terminal, press)).toBe(false);
    expect(split).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    Reflect.deleteProperty(navigator, "keyboard");
  }
});

test("Web 宿主保留的关闭键优先于分屏字符，单独 AltGraph 标志也放行", () => {
  const stop = startShortcuts(undefined);
  const split = vi.fn();
  try {
    const { getByLabelText } = render(<SplitRight onSplitRight={split} />);
    const terminal = getByLabelText("终端输入");
    terminal.focus();
    expect(
      fireEvent.keyDown(terminal, { key: "O", code: "KeyW", ctrlKey: true, shiftKey: true }),
    ).toBe(true);
    const altGraph = new KeyboardEvent("keydown", {
      key: "O",
      code: "KeyO",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    vi.spyOn(altGraph, "getModifierState").mockImplementation((key) => key === "AltGraph");
    expect(fireEvent(terminal, altGraph)).toBe(true);
    expect(split).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

test("Web 的 ⌘J（临时终端）在可执行时于工作台任意位置消费", () => {
  const userAgent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
  const stop = startShortcuts(undefined);
  const open = vi.fn();
  function Workbench({ available }: { available: boolean }) {
    useShortcut("toggle-scratch", open, { available });
    return (
      <>
        <button type="button">工作台</button>
        <textarea data-terminal-input-active aria-label="终端输入" />
      </>
    );
  }
  const press = { key: "j", code: "KeyJ", metaKey: true };
  try {
    const { getByRole, rerender } = render(<Workbench available />);
    const outside = getByRole("button");
    outside.focus();
    expect(fireEvent.keyDown(outside, press)).toBe(false);
    expect(fireEvent.keyUp(outside, press)).toBe(false);
    const input = getByRole("textbox");
    input.focus();
    expect(fireEvent.keyDown(input, { ...press, isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(input, press)).toBe(false);
    expect(fireEvent.keyUp(input, press)).toBe(false);
    rerender(<Workbench available={false} />);
    expect(fireEvent.keyDown(input, press)).toBe(true);
    expect(fireEvent.keyUp(input, press)).toBe(true);
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    userAgent.mockRestore();
  }
});

test("主动诊断区真实聚焦时不执行桌面整页缩放，离开后恢复", () => {
  const zoom = vi.fn(async () => {});
  const stop = startShortcuts({
    shortcuts: {
      sync: async () => {},
      result: async () => {},
      onCommand: () => () => {},
      zoom,
    },
  });
  try {
    const { getByRole } = render(
      <>
        <button type="button" data-shortcut-diagnostic-active>
          试按区域
        </button>
        <button type="button">其他区域</button>
      </>,
    );
    const diagnostic = getByRole("button", { name: "试按区域" });
    const outside = getByRole("button", { name: "其他区域" });
    const chord = { key: "=", code: "Equal", ctrlKey: true };
    diagnostic.focus();
    fireEvent.keyDown(diagnostic, chord);
    fireEvent.keyUp(diagnostic, chord);
    expect(zoom).not.toHaveBeenCalled();
    outside.focus();
    fireEvent.keyDown(outside, chord);
    fireEvent.keyUp(outside, chord);
    expect(zoom).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

test("新建 Space 目标 core 变化使旧原生命令过期，离线时不可用", async () => {
  const sync = vi.fn(async (_snapshot: DesktopShortcutSnapshot) => {});
  const result = vi.fn(async (_result: unknown) => {});
  let deliver: (command: unknown) => void = () => {};
  const stop = startShortcuts({
    shortcuts: {
      sync,
      result,
      onCommand: (handler) => {
        deliver = handler;
        return () => {};
      },
    },
  });
  const create = vi.fn();
  function Target({ core, available }: { core: string; available: boolean }) {
    useShortcut("new-space", create, { target: JSON.stringify(["env", core]), available });
    return <button type="button">工作台</button>;
  }
  try {
    const { getByRole, rerender } = render(<Target core="one" available />);
    getByRole("button").focus();
    const snapshot = () => sync.mock.calls.at(-1)?.[0];
    await waitFor(() => expect(snapshot()?.available).toContain("new-space"));
    const previous = snapshot()!;
    rerender(<Target core="two" available />);
    await waitFor(() => expect(snapshot()!.generation).toBeGreaterThan(previous.generation));
    deliver({
      document: previous.document,
      generation: previous.generation,
      request: 1,
      action: "new-space",
    });
    await waitFor(() =>
      expect(result).toHaveBeenCalledWith(
        expect.objectContaining({ request: 1, outcome: "stale" }),
      ),
    );
    expect(create).not.toHaveBeenCalled();
    rerender(<Target core="two" available={false} />);
    await waitFor(() => expect(snapshot()?.available).not.toContain("new-space"));
    const current = snapshot()!;
    deliver({
      document: current.document,
      generation: current.generation,
      request: 2,
      action: "new-space",
    });
    await waitFor(() =>
      expect(result).toHaveBeenCalledWith(
        expect.objectContaining({ request: 2, outcome: "unavailable" }),
      ),
    );
    expect(create).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

test("桌面布局变更刷新世代，未知布局按键放行，当前菜单命令仍可达且只执行一次", async () => {
  // Keyboard layout polls every 1s: record that 1s polling callback and trigger it manually in the test instead of
  // waiting 1s in real time (the real timer still runs; extra refreshes do not affect assertions). Other setInterval calls (like waitFor's own polling) stay untouched.
  const polls: (() => void)[] = [];
  // In jsdom window is globalThis, so window.setInterval in production code resolves to this same property.
  const realSetInterval = globalThis.setInterval;
  const interval = vi
    .spyOn(globalThis, "setInterval")
    .mockImplementation((callback, delay, ...args) => {
      if (delay === 1000) polls.push(() => callback());
      return realSetInterval(callback, delay, ...args);
    });
  const nextLayoutPoll = () => {
    expect(polls).toHaveLength(1);
    act(() => polls.forEach((poll) => poll()));
  };
  const source = new EventTarget();
  const readLayout = vi.fn(async () => new Map([["KeyN", "b"]]));
  Object.defineProperty(source, "getLayoutMap", { value: readLayout });
  Object.defineProperty(navigator, "keyboard", { value: source, configurable: true });
  const sync = vi.fn(async (_snapshot: DesktopShortcutSnapshot) => {});
  const result = vi.fn(async (_result: unknown) => {});
  const subscriber = vi.fn((_command: unknown) => {});
  const onCommand = (handler: (command: unknown) => void) => {
    subscriber.mockImplementation(handler);
    return () => {
      subscriber.mockReset();
    };
  };
  const stop = startShortcuts({ shortcuts: { sync, result, onCommand } });
  const toggle = vi.fn();
  function Sidebar() {
    useShortcut("toggle-sidebar", toggle);
    return <button type="button">收起侧栏</button>;
  }
  try {
    const { getByRole } = render(<Sidebar />);
    const button = getByRole("button", { name: "收起侧栏" });
    button.focus();
    const snapshot = () => sync.mock.calls.at(-1)?.[0];
    await waitFor(() =>
      expect(snapshot()).toMatchObject({
        scope: "workbench",
        available: ["toggle-sidebar"],
      }),
    );
    await waitFor(() => expect(layoutConfirmed(snapshot(), "toggle-sidebar")).toBe(true));
    const initial = snapshot()!;
    const press = { key: "B", code: "KeyN", ctrlKey: true, shiftKey: true };
    expect(fireEvent.keyDown(button, { ...press, isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(button, press)).toBe(false);
    expect(fireEvent.keyUp(button, press)).toBe(false);
    expect(toggle).toHaveBeenCalledTimes(1);

    // Keystroke refutes first: the candidate layout map may still report Latin B within the same focus.
    expect(fireEvent.keyDown(button, { ...press, key: "И" })).toBe(true);
    expect(fireEvent.keyUp(button, { ...press, key: "И" })).toBe(true);
    await waitFor(() => expect(layoutConfirmed(snapshot(), "toggle-sidebar")).toBe(false));
    const refuted = snapshot()!;
    expect(refuted.generation).toBeGreaterThan(initial.generation);
    const reads = readLayout.mock.calls.length;
    nextLayoutPoll();
    await waitFor(() => expect(readLayout.mock.calls.length).toBeGreaterThan(reads));
    expect(layoutConfirmed(snapshot(), "toggle-sidebar")).toBe(false);
    // Back on the Latin input source, only a matching real keystroke reconfirms the same candidate map.
    expect(fireEvent.keyDown(button, press)).toBe(false);
    expect(fireEvent.keyUp(button, press)).toBe(false);
    await waitFor(() => expect(layoutConfirmed(snapshot(), "toggle-sidebar")).toBe(true));
    const restored = snapshot()!.generation;

    readLayout.mockResolvedValue(new Map([["KeyN", "и"]]));
    // Simulate a host that implements EventTarget but emits no layoutchange when the input source changes.
    nextLayoutPoll();
    await waitFor(() => {
      expect(snapshot()?.generation).toBeGreaterThan(restored);
      expect(layoutConfirmed(snapshot(), "toggle-sidebar")).toBe(false);
    });
    expect(fireEvent.keyDown(button, press)).toBe(true);
    expect(fireEvent.keyUp(button, press)).toBe(true);
    const { document, generation } = snapshot()!;
    subscriber({ document, generation: initial.generation, request: 1, action: "toggle-sidebar" });
    subscriber({ document, generation, request: 2, action: "toggle-sidebar" });
    subscriber({ document, generation, request: 2, action: "toggle-sidebar" });
    expect(result.mock.calls.map(([receipt]) => receipt)).toMatchObject([
      { request: 1, outcome: "stale" },
      { request: 2, outcome: "executed" },
    ]);
    expect(toggle).toHaveBeenCalledTimes(3);
  } finally {
    stop();
    Reflect.deleteProperty(navigator, "keyboard");
    interval.mockRestore();
  }
});

test("布局 API 缺失时，窗口恢复焦点仍重新发布可用动作", async () => {
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const sync = vi.fn(async (_snapshot: DesktopShortcutSnapshot) => {});
  const stop = startShortcuts({
    shortcuts: {
      sync,
      result: async () => {},
      onCommand: () => () => {},
    },
  });
  function Sidebar() {
    useShortcut("toggle-sidebar", () => {});
    return (
      <>
        <button type="button">收起侧栏</button>
        <section aria-label="终端视口">
          <textarea aria-label="终端输入" />
        </section>
      </>
    );
  }
  try {
    const { getByRole } = render(<Sidebar />);
    getByRole("button").focus();
    const snapshot = () => sync.mock.calls.at(-1)?.[0];
    await waitFor(() => expect(snapshot()?.available).toContain("toggle-sidebar"));
    hasFocus.mockReturnValue(false);
    fireEvent.blur(window);
    await waitFor(() => expect(snapshot()?.scope).toBe("outside"));
    const outside = snapshot()!.generation;
    hasFocus.mockReturnValue(true);
    fireEvent.focus(window);
    await waitFor(() =>
      expect(snapshot()).toMatchObject({
        generation: outside + 1,
        scope: "workbench",
        available: ["toggle-sidebar"],
      }),
    );
    const input = getByRole("textbox", { name: "终端输入" });
    input.focus();
    await waitFor(() => expect(snapshot()?.scope).toBe("local"));
    input.parentElement?.setAttribute("data-terminal-input-active", "true");
    await waitFor(() =>
      expect(snapshot()).toMatchObject({
        scope: "terminal",
        available: ["toggle-sidebar"],
      }),
    );
  } finally {
    stop();
    hasFocus.mockRestore();
  }
});

test("Windows 设置组合只在工作台可用，终端、表单及组字交还原键", async () => {
  const platform = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows");
  const source = new EventTarget();
  Object.defineProperty(source, "getLayoutMap", {
    value: async () => new Map([["Comma", ","]]),
  });
  Object.defineProperty(navigator, "keyboard", { value: source, configurable: true });
  const sync = vi.fn(async (_snapshot: DesktopShortcutSnapshot) => {});
  const stop = startShortcuts({
    shortcuts: { sync, result: async () => {}, onCommand: () => () => {} },
  });
  const openSettings = vi.fn();
  function Workbench() {
    useShortcut("settings", openSettings);
    return (
      <>
        <button type="button">工具栏</button>
        <input aria-label="名称" />
        <textarea data-terminal-input-active aria-label="终端输入" />
      </>
    );
  }
  try {
    const { getByRole, getByLabelText } = render(<Workbench />);
    const button = getByRole("button", { name: "工具栏" });
    button.focus();
    await waitFor(() =>
      expect(layoutConfirmed(sync.mock.calls.at(-1)?.[0], "settings")).toBe(true),
    );
    const press = { key: ",", code: "Comma", ctrlKey: true };
    expect(fireEvent.keyDown(button, { ...press, isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(button, press)).toBe(false);
    expect(fireEvent.keyUp(button, press)).toBe(false);
    for (const label of ["终端输入", "名称"]) {
      const field = getByLabelText(label);
      field.focus();
      expect(fireEvent.keyDown(field, press)).toBe(true);
      expect(fireEvent.keyUp(field, press)).toBe(true);
    }
    expect(openSettings).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    platform.mockRestore();
    Reflect.deleteProperty(navigator, "keyboard");
  }
});

test("Windows 标签直达接受 Shift 交付的数字，仅信任对应底键的 Shift 符号", async () => {
  const platform = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows");
  const source = new EventTarget();
  Object.defineProperty(source, "getLayoutMap", {
    value: async () =>
      new Map([
        ["Digit1", "1"],
        ["Digit2", "2"],
        ["Digit7", "é"],
      ]),
  });
  Object.defineProperty(navigator, "keyboard", { value: source, configurable: true });
  const stop = startShortcuts({
    shortcuts: { sync: async () => {}, result: async () => {}, onCommand: () => () => {} },
  });
  const select = vi.fn();
  function Workbench() {
    useShortcut("select-tab-2", select);
    return <textarea data-terminal-input-active aria-label="终端输入" />;
  }
  try {
    const { getByRole } = render(<Workbench />);
    const input = getByRole("textbox");
    input.focus();
    await waitFor(() => expect(getKeyboardLayout()?.get("Digit7")).toBe("é"));
    const mods = { ctrlKey: true, shiftKey: true };
    for (const press of [
      { code: "Digit7", key: "2" },
      { code: "Digit2", key: "@" },
      { code: "Digit2", key: '"' },
    ]) {
      expect(fireEvent.keyDown(input, { ...mods, ...press })).toBe(false);
      expect(fireEvent.keyUp(input, { ...mods, ...press })).toBe(false);
    }
    for (const press of [
      { code: "Digit1", key: "2" },
      { code: "Digit2", key: "£" },
    ]) {
      expect(fireEvent.keyDown(input, { ...mods, ...press })).toBe(true);
      expect(fireEvent.keyUp(input, { ...mods, ...press })).toBe(true);
    }
    const altGraph = new KeyboardEvent("keydown", {
      ...mods,
      key: "2",
      code: "Digit7",
      bubbles: true,
      cancelable: true,
    });
    vi.spyOn(altGraph, "getModifierState").mockImplementation((key) => key === "AltGraph");
    expect(fireEvent(input, altGraph)).toBe(true);
    expect(select).toHaveBeenCalledTimes(3);
  } finally {
    stop();
    platform.mockRestore();
    Reflect.deleteProperty(navigator, "keyboard");
  }
});

test("toggle-right-panel routes Meta+Alt+b on Apple and Ctrl+Alt+b on Linux across Web workbench and terminal", () => {
  for (const { label, userAgent, rightPanelPress } of [
    {
      label: "Apple Web",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/135.0.0.0",
      // Real macOS Option+Cmd+B delivers "∫" for KeyB.
      rightPanelPress: { key: "∫", code: "KeyB", metaKey: true, altKey: true },
    },
    {
      label: "Linux Web",
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/135.0.0.0",
      rightPanelPress: { key: "b", code: "KeyB", ctrlKey: true, altKey: true },
    },
  ]) {
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
    const stop = startShortcuts(undefined);
    const toggleRight = vi.fn();
    function Surface({ profile }: { profile: "files" | "bot-home" | "none" }) {
      useShortcut("toggle-right-panel", toggleRight, {
        available: profile !== "none",
        rightPanel: { surface: profile, open: false },
      });
      return (
        <div>
          <button type="button">Workbench area ({label})</button>
          <textarea data-terminal-input-active aria-label="Terminal input" />
        </div>
      );
    }
    try {
      const { getByRole, getByLabelText, rerender, unmount } = render(<Surface profile="files" />);
      const area = getByRole("button", { name: `Workbench area (${label})` });
      const terminal = getByLabelText("Terminal input");

      area.focus();
      expect(fireEvent.keyDown(area, rightPanelPress)).toBe(false);
      expect(fireEvent.keyUp(area, rightPanelPress)).toBe(false);
      expect(toggleRight).toHaveBeenCalledTimes(1);

      terminal.focus();
      expect(fireEvent.keyDown(terminal, rightPanelPress)).toBe(false);
      expect(fireEvent.keyUp(terminal, rightPanelPress)).toBe(false);
      expect(toggleRight).toHaveBeenCalledTimes(2);

      // Bot surface: toggle-right-panel toggles Bot home.
      rerender(<Surface profile="bot-home" />);
      area.focus();
      expect(fireEvent.keyDown(area, rightPanelPress)).toBe(false);
      expect(fireEvent.keyUp(area, rightPanelPress)).toBe(false);
      expect(toggleRight).toHaveBeenCalledTimes(3);

      // None surface (Workspaces / noCore): toggle-right-panel is disabled and does not consume the key.
      rerender(<Surface profile="none" />);
      area.focus();
      expect(fireEvent.keyDown(area, rightPanelPress)).toBe(true);
      expect(toggleRight).toHaveBeenCalledTimes(3);
      unmount();
    } finally {
      stop();
      ua.mockRestore();
    }
  }
});

test("toggle-files (Cmd+Shift+E) runs only on Space views and never opens Files or Bot home on Bot or Workspaces views", () => {
  const ua = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/135.0.0.0");
  const stop = startShortcuts(undefined);
  const toggleRight = vi.fn();
  const toggleFiles = vi.fn();
  const filesPress = { key: "E", code: "KeyE", metaKey: true, shiftKey: true };
  function Surface({ profile }: { profile: "files" | "bot-home" | "none" }) {
    useShortcut("toggle-right-panel", toggleRight, {
      available: profile !== "none",
      rightPanel: { surface: profile, open: false },
    });
    useShortcut("toggle-files", toggleFiles, {
      available: profile === "files",
    });
    return <button type="button">Surface focus</button>;
  }
  try {
    const { getByRole, rerender, unmount } = render(<Surface profile="files" />);
    const area = getByRole("button", { name: "Surface focus" });

    area.focus();
    expect(fireEvent.keyDown(area, filesPress)).toBe(false);
    expect(fireEvent.keyUp(area, filesPress)).toBe(false);
    expect(toggleFiles).toHaveBeenCalledTimes(1);
    expect(toggleRight).not.toHaveBeenCalled();

    rerender(<Surface profile="bot-home" />);
    area.focus();
    expect(fireEvent.keyDown(area, filesPress)).toBe(true);
    expect(toggleFiles).toHaveBeenCalledTimes(1);
    expect(toggleRight).not.toHaveBeenCalled();

    rerender(<Surface profile="none" />);
    area.focus();
    expect(fireEvent.keyDown(area, filesPress)).toBe(true);
    expect(toggleFiles).toHaveBeenCalledTimes(1);
    expect(toggleRight).not.toHaveBeenCalled();
    unmount();
  } finally {
    stop();
    ua.mockRestore();
  }
});
