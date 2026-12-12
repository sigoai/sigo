import type { ShortcutOverride } from "@sigo/keymap";
import type { DesktopShortcutSnapshot } from "@sigo/keymap/desktop-contract";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { getKeyboardLayout } from "./keyboard-layout.ts";
import {
  consumeFocusKey,
  consumeNativePaste,
  isForwardedHostKey,
  registerTerminalComposition,
  retainFocusKey,
  runShortcut,
  startShortcuts,
  useShortcut,
  useShortcutHint,
  useShortcutTargets,
} from "./shortcuts.ts";
import { WORKBENCH_COMMANDS } from "./workbench-commands.ts";

/** Layout-confirmed defaults show their chord in the native menu; unconfirmed ones say so instead. */
function layoutConfirmed(snapshot: DesktopShortcutSnapshot | undefined, id: string) {
  const labels = snapshot?.menu.find(({ action }) => action === id)?.labels;
  return labels !== undefined && labels[0] !== "Keyboard layout unconfirmed";
}

// jsdom takes the non-Apple branch, so split-right is Ctrl+Shift+O.

function SplitRight({ onSplitRight }: { onSplitRight: () => void | false }) {
  useShortcut("split-right", onSplitRight);
  return <textarea data-terminal-input-active aria-label="终端输入" />;
}

describe("统一键位层（Web）", () => {
  let stop: () => void;
  beforeEach(() => {
    stop = startShortcuts(undefined);
  });
  afterEach(() => stop());

  test("关闭窗格没有有效目标时不可执行", () => {
    const close = vi.fn();
    function NoTarget() {
      useShortcut("close-pane", close, { available: false });
      return null;
    }
    render(<NoTarget />);
    expect(runShortcut("close-pane")).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });

  test("终端有焦点时，登记的组合在 capture 阶段被拦下并交给处理器", () => {
    const onSplitRight = vi.fn();
    const { getByLabelText } = render(<SplitRight onSplitRight={onSplitRight} />);
    const terminal = getByLabelText("终端输入");
    terminal.focus();
    const reached = vi.fn();
    terminal.addEventListener("keydown", reached);

    const delivered = fireEvent.keyDown(terminal, {
      key: "O",
      code: "KeyO",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(delivered).toBe(false);
    expect(onSplitRight).toHaveBeenCalledTimes(1);
    expect(reached).not.toHaveBeenCalled();
  });

  test("读回终端内的物理重绑后，新组合执行拆分，旧默认完整放行", async () => {
    const userAgent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Linux");
    const key = "sigo:keyboard:web:linux";
    const previous = localStorage.getItem(key);
    stop();
    const source = new EventTarget();
    Object.defineProperty(source, "getLayoutMap", {
      value: async () => new Map([["KeyM", "n"]]),
    });
    Object.defineProperty(navigator, "keyboard", { value: source, configurable: true });
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 3,
          host: "web",
          platform: "linux",
          autoCopy: false,
          terminalExit: "F9",
          bindings: [
            {
              action: "split-right",
              scope: "terminal",
              kind: "bind",
              trigger: { kind: "physical", code: "KeyM", modifiers: ["Control", "Shift"] },
            },
          ],
        }),
      );
      stop = startShortcuts(undefined);
      const onSplitRight = vi.fn();
      const { getByLabelText } = render(<SplitRight onSplitRight={onSplitRight} />);
      const terminal = getByLabelText("终端输入");
      terminal.focus();
      await waitFor(() => expect(getKeyboardLayout()?.get("KeyM")).toBe("n"));
      const current = { key: "N", code: "KeyM", ctrlKey: true, shiftKey: true };
      expect(fireEvent.keyDown(terminal, current)).toBe(false);
      expect(fireEvent.keyUp(terminal, current)).toBe(false);

      const old = { key: "O", code: "KeyO", ctrlKey: true, shiftKey: true };
      expect(fireEvent.keyDown(terminal, old)).toBe(true);
      expect(fireEvent.keyUp(terminal, old)).toBe(true);
      expect(onSplitRight).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      Reflect.deleteProperty(navigator, "keyboard");
      userAgent.mockRestore();
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });

  test("没登记的按键原样到达终端", () => {
    const onSplitRight = vi.fn();
    const { getByLabelText } = render(<SplitRight onSplitRight={onSplitRight} />);
    const terminal = getByLabelText("终端输入");
    terminal.focus();
    const reached = vi.fn();
    terminal.addEventListener("keydown", reached);

    for (const press of [
      { key: "c", code: "KeyC", ctrlKey: true },
      { key: "o", code: "KeyO", ctrlKey: true },
      { key: "Escape", code: "Escape" },
      { key: "b", code: "KeyB", altKey: true },
    ])
      expect(fireEvent.keyDown(terminal, press)).toBe(true);
    expect(reached).toHaveBeenCalledTimes(4);
    expect(onSplitRight).not.toHaveBeenCalled();
  });

  test("窗格放大只消费可执行的完整按键，保护组字、AltGr 和无目标事件", () => {
    const zoom = vi.fn<() => void | false>();
    function Target() {
      useShortcut("toggle-pane-zoom", zoom);
      return (
        <>
          <textarea data-terminal-input-active aria-label="终端输入" />
          <input aria-label="标签名称" />
        </>
      );
    }
    const { getByLabelText } = render(<Target />);
    const terminal = getByLabelText("终端输入");
    const form = getByLabelText("标签名称");
    const chord = { key: "Enter", code: "Enter", ctrlKey: true, shiftKey: true };
    function release(target: HTMLElement) {
      return fireEvent.keyUp(target, { key: "Enter", code: "Enter" });
    }

    form.focus();
    expect(fireEvent.keyDown(form, chord)).toBe(true);
    expect(release(form)).toBe(true);
    terminal.focus();
    const composing = vi.fn(() => true);
    const stopComposition = registerTerminalComposition(terminal, composing);
    try {
      expect(fireEvent.keyDown(terminal, chord)).toBe(true);
      expect(release(terminal)).toBe(true);
      composing.mockReturnValue(false);
      const altGraph = new KeyboardEvent("keydown", { ...chord, cancelable: true, bubbles: true });
      Object.defineProperty(altGraph, "getModifierState", {
        value: (key: string) => key === "AltGraph",
      });
      expect(terminal.dispatchEvent(altGraph)).toBe(true);
      expect(release(terminal)).toBe(true);
      expect(zoom).not.toHaveBeenCalled();
      zoom.mockReturnValueOnce(false);
      expect(fireEvent.keyDown(terminal, chord)).toBe(true);
      expect(fireEvent.keyDown(terminal, { ...chord, repeat: true })).toBe(true);
      expect(release(terminal)).toBe(true);
      expect(fireEvent.keyDown(terminal, chord)).toBe(false);
      form.focus();
      expect(fireEvent.keyDown(form, { ...chord, repeat: true })).toBe(false);
      expect(release(form)).toBe(false);
      expect(zoom).toHaveBeenCalledTimes(2);
    } finally {
      stopComposition();
    }
  });

  test("登记但未接处理器时，按下和松开均放行", () => {
    const { getByLabelText } = render(<SplitRight onSplitRight={() => undefined} />);
    const terminal = getByLabelText("终端输入");
    terminal.focus();
    const reached = vi.fn();
    terminal.addEventListener("keydown", reached);
    terminal.addEventListener("keyup", reached);
    const press = { key: "E", code: "KeyE", ctrlKey: true, shiftKey: true };
    expect(fireEvent.keyDown(terminal, press)).toBe(true);
    expect(fireEvent.keyUp(terminal, press)).toBe(true);
    expect(reached).toHaveBeenCalledTimes(2);
  });

  test("按下时没有目标，后续就算有目标也放行连发和松开", () => {
    const onSplitRight = vi.fn<() => void | false>().mockReturnValue(false);
    const { getByLabelText } = render(<SplitRight onSplitRight={onSplitRight} />);
    const terminal = getByLabelText("终端输入");
    terminal.focus();
    const reached = vi.fn();
    terminal.addEventListener("keydown", reached);
    terminal.addEventListener("keyup", reached);
    const press = { key: "O", code: "KeyO", ctrlKey: true, shiftKey: true };
    expect(fireEvent.keyDown(terminal, press)).toBe(true);
    onSplitRight.mockReturnValue(undefined);
    expect(fireEvent.keyDown(terminal, { ...press, repeat: true })).toBe(true);
    expect(fireEvent.keyUp(terminal, press)).toBe(true);
    expect(reached).toHaveBeenCalledTimes(3);
    expect(onSplitRight).toHaveBeenCalledTimes(1);
  });

  test("动作已处理按下，卸载处理器或先松开修饰键后仍屏蔽对应连发和松开", () => {
    const onSplitRight = vi.fn();
    const { getByLabelText, rerender } = render(<SplitRight onSplitRight={onSplitRight} />);
    const terminal = getByLabelText("终端输入");
    terminal.focus();
    expect(
      fireEvent.keyDown(terminal, { key: "O", code: "KeyO", ctrlKey: true, shiftKey: true }),
    ).toBe(false);
    rerender(<textarea data-terminal-input-active aria-label="终端输入" />);
    const input = getByLabelText("终端输入");
    input.focus();
    expect(fireEvent.keyDown(input, { key: "o", code: "KeyO", repeat: true })).toBe(false);
    const orphaned = vi.fn();
    input.addEventListener("keydown", orphaned);
    fireEvent.keyDown(input, {
      key: "o",
      code: "KeyO",
      repeat: true,
      isComposing: true,
      cancelable: false,
    });
    expect(orphaned).not.toHaveBeenCalled();
    expect(fireEvent.keyUp(input, { key: "o", code: "KeyO", isComposing: true })).toBe(false);
    expect(fireEvent.keyDown(input, { key: "o", code: "KeyO" })).toBe(true);
    expect(onSplitRight).toHaveBeenCalledTimes(1);
  });

  test("窗口失焦丢失松开时，清理旧归属且连发不重新执行", () => {
    const onSplitRight = vi.fn();
    const { getByLabelText } = render(<SplitRight onSplitRight={onSplitRight} />);
    const input = getByLabelText("终端输入");
    input.focus();
    const press = { key: "O", code: "KeyO", ctrlKey: true, shiftKey: true };
    expect(fireEvent.keyDown(input, press)).toBe(false);
    fireEvent.blur(window);
    expect(fireEvent.keyDown(input, { ...press, repeat: true })).toBe(true);
    expect(fireEvent.keyUp(input, press)).toBe(true);
    expect(fireEvent.keyDown(input, press)).toBe(false);
    expect(onSplitRight).toHaveBeenCalledTimes(2);
  });

  test("具名焦点键缺少 code 或只在部分事件提供 code 时仍完成按键闭环", () => {
    const { getByLabelText } = render(<textarea aria-label="输出区" />);
    const output = getByLabelText("输出区");
    const reached = vi.fn();
    output.addEventListener("keydown", (event) => {
      if (event.repeat) reached();
      else consumeFocusKey(event);
    });
    output.addEventListener("keyup", reached);
    expect(fireEvent.keyDown(output, { key: "Escape" })).toBe(false);
    expect(fireEvent.keyDown(output, { key: "Escape", code: "Escape", repeat: true })).toBe(false);
    expect(fireEvent.keyUp(output, { key: "Escape" })).toBe(false);
    expect(reached).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(output, { key: "x" })).toBe(true);
  });

  test("按钮的 Enter 首次按下保留原生激活，关闭后连发和松开不进终端", () => {
    const { getByRole, getByLabelText } = render(
      <>
        <button type="button" onKeyDown={(event) => retainFocusKey(event.nativeEvent)}>
          取消
        </button>
        <textarea data-terminal-input-active aria-label="终端输入" />
      </>,
    );
    const button = getByRole("button", { name: "取消" });
    const terminal = getByLabelText("终端输入");
    const enter = { key: "Enter", code: "Enter" };
    button.focus();
    expect(fireEvent.keyDown(button, enter)).toBe(true);
    terminal.focus();
    expect(fireEvent.keyDown(terminal, { ...enter, repeat: true })).toBe(false);
    expect(fireEvent.keyUp(terminal, enter)).toBe(false);
    expect(fireEvent.keyDown(terminal, enter)).toBe(true);
  });

  test("焦点在普通表单时，不执行 Web 终端快捷键", () => {
    const onSplitRight = vi.fn();
    const { getByLabelText } = render(
      <>
        <SplitRight onSplitRight={onSplitRight} />
        <input aria-label="普通表单" />
      </>,
    );
    const form = getByLabelText("普通表单");
    form.focus();
    expect(fireEvent.keyDown(form, { key: "O", code: "KeyO", ctrlKey: true, shiftKey: true })).toBe(
      true,
    );
    expect(onSplitRight).not.toHaveBeenCalled();
  });

  test("组字、额外修饰、宿主已处理的按键和不可取消事件均不执行动作", () => {
    const onSplitRight = vi.fn();
    const { getByLabelText } = render(<SplitRight onSplitRight={onSplitRight} />);
    const terminal = getByLabelText("终端输入");
    terminal.focus();
    const press = { key: "O", code: "KeyO", ctrlKey: true, shiftKey: true };
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { metaKey: true }]) {
      expect(fireEvent.keyDown(terminal, { ...press, ...extra })).toBe(true);
    }
    const handled = new KeyboardEvent("keydown", { ...press, bubbles: true, cancelable: true });
    handled.preventDefault();
    fireEvent(terminal, handled);
    expect(fireEvent.keyDown(terminal, { ...press, cancelable: false })).toBe(true);
    expect(onSplitRight).not.toHaveBeenCalled();
  });

  test("AltGr 和可疑 Ctrl+Alt 字符组合不触发拆分", () => {
    const onSplit = vi.fn();
    function SplitPane() {
      useShortcut("split-down", onSplit);
      return <textarea data-terminal-input-active aria-label="终端输入" />;
    }
    const { getByLabelText } = render(<SplitPane />);
    const terminal = getByLabelText("终端输入");
    terminal.focus();
    const press = { code: "KeyE", ctrlKey: true, altKey: true, shiftKey: true };
    const altGraph = new KeyboardEvent("keydown", {
      ...press,
      key: "Dead",
      bubbles: true,
      cancelable: true,
    });
    vi.spyOn(altGraph, "getModifierState").mockImplementation((key) => key === "AltGraph");
    expect(fireEvent(terminal, altGraph)).toBe(true);
    expect(fireEvent.keyDown(terminal, { ...press, key: "Ð" })).toBe(true);
    expect(onSplit).not.toHaveBeenCalled();
  });

  test("Web 的设置组合留给浏览器，不拦 ⌘/Ctrl+,", () => {
    const { getByLabelText } = render(<SplitRight onSplitRight={() => undefined} />);
    const terminal = getByLabelText("终端输入");
    terminal.focus();
    const reached = vi.fn();
    terminal.addEventListener("keydown", reached);
    expect(
      fireEvent.keyDown(terminal, {
        key: ",",
        code: "Comma",
        ctrlKey: true,
        shiftKey: true,
      }),
    ).toBe(true);
    expect(reached).toHaveBeenCalledTimes(1);
  });

  test("Web 的关闭窗格组合留给浏览器，关窗格和标签只走菜单与中键", () => {
    const onClose = vi.fn();
    function ClosePane() {
      useShortcut("close-pane", onClose);
      return <textarea data-terminal-input-active aria-label="终端输入" />;
    }
    const { getByLabelText } = render(<ClosePane />);
    const terminal = getByLabelText("终端输入");
    terminal.focus();
    expect(
      fireEvent.keyDown(terminal, { key: "W", code: "KeyW", ctrlKey: true, shiftKey: true }),
    ).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  test("组件卸载后处理器随之移除", () => {
    const onSplitRight = vi.fn();
    const { unmount } = render(<SplitRight onSplitRight={onSplitRight} />);
    unmount();
    fireEvent.keyDown(document.body, { key: "O", code: "KeyO", ctrlKey: true, shiftKey: true });
    expect(onSplitRight).not.toHaveBeenCalled();
  });

  test("处理器挂上、卸下时，订阅方看到能不能执行（⌘K 据此列出新建终端）", () => {
    function WorkbenchArea() {
      useShortcut("new-terminal", () => undefined);
      return null;
    }
    function Palette() {
      return <p>{useShortcutTargets().get("new-terminal")?.available ? "能新建" : "不能新建"}</p>;
    }
    const { getByText, rerender } = render(
      <>
        <Palette />
      </>,
    );
    expect(getByText("不能新建")).toBeTruthy();
    rerender(
      <>
        <Palette />
        <WorkbenchArea />
      </>,
    );
    expect(getByText("能新建")).toBeTruthy();
    rerender(
      <>
        <Palette />
      </>,
    );
    expect(getByText("不能新建")).toBeTruthy();
  });
});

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

test("Web 的 ⌘J 仅在可执行的终端输入焦点内消费", () => {
  const userAgent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
  const stop = startShortcuts(undefined);
  const open = vi.fn();
  function Workbench({ available }: { available: boolean }) {
    useShortcut("next-attention", open, { available });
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
    expect(fireEvent.keyDown(outside, press)).toBe(true);
    expect(fireEvent.keyUp(outside, press)).toBe(true);
    const input = getByRole("textbox");
    input.focus();
    expect(fireEvent.keyDown(input, { ...press, isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(input, press)).toBe(false);
    expect(fireEvent.keyUp(input, press)).toBe(false);
    rerender(<Workbench available={false} />);
    expect(fireEvent.keyDown(input, press)).toBe(true);
    expect(fireEvent.keyUp(input, press)).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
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

function startConfiguredDesktop(
  binding: ShortcutOverride,
  platform: "macos" | "linux" | "windows" = "linux",
) {
  const key = `sigo:keyboard:desktop:${platform}`;
  const saved = localStorage.getItem(key);
  const userAgent = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue(
      platform === "macos" ? "Macintosh" : platform === "windows" ? "Windows" : "Linux",
    );
  localStorage.setItem(
    key,
    JSON.stringify({
      version: 3,
      host: "desktop",
      platform,
      autoCopy: false,
      bindings: [binding],
    }),
  );
  const stop = startShortcuts({
    shortcuts: { sync: async () => {}, result: async () => {}, onCommand: () => () => {} },
  });
  return () => {
    stop();
    if (saved === null) localStorage.removeItem(key);
    else localStorage.setItem(key, saved);
    userAgent.mockRestore();
  };
}

test("Windows 按住独立的显式粘贴键时仍可发起普通 Ctrl+V", () => {
  const stop = startConfiguredDesktop(
    {
      action: "paste",
      scope: "terminal",
      kind: "bind",
      allowProgramInput: true,
      trigger: { kind: "physical", code: "F8", modifiers: ["Control"] },
    },
    "windows",
  );
  const paste = vi.fn();
  function Terminal() {
    useShortcut("paste", paste);
    return <textarea data-terminal-input-active aria-label="终端输入" />;
  }
  try {
    const input = render(<Terminal />).getByRole("textbox");
    input.focus();
    fireEvent.keyDown(input, { key: "F8", code: "F8", ctrlKey: true });
    expect(paste).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: "v", code: "KeyV", ctrlKey: true });
    const native = new Event("paste", { bubbles: true });
    const handled = vi.fn((event: Event) => consumeNativePaste(event));
    input.addEventListener("paste", handled);
    fireEvent(input, native);
    expect(handled).toHaveReturnedWith(false);
  } finally {
    stop();
  }
});

test("macOS 显式粘贴只消费同一输入区随后的一次原生 paste", () => {
  const platform = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
  const stop = startShortcuts({
    shortcuts: { sync: async () => {}, result: async () => {}, onCommand: () => () => {} },
  });
  function Terminal() {
    useShortcut("paste", () => undefined);
    return (
      <>
        <textarea data-terminal-input-active aria-label="终端输入" />
        <textarea aria-label="其他输入" />
      </>
    );
  }
  try {
    const view = render(<Terminal />);
    const input = view.getByRole("textbox", { name: "终端输入" });
    const other = view.getByRole("textbox", { name: "其他输入" });
    const handled = vi.fn((event: Event) => consumeNativePaste(event));
    for (const target of [input, other]) target.addEventListener("paste", handled);
    input.focus();
    fireEvent.keyDown(input, { key: "v", code: "KeyV", metaKey: true });
    for (const target of [other, input, input]) fireEvent.paste(target);
    expect(handled.mock.results.map(({ value }) => value)).toEqual([false, true, false]);
  } finally {
    stop();
    platform.mockRestore();
  }
});

test("macOS 已生效的显式终端 Ctrl+V 绑定优先于同机规则", () => {
  const stop = startConfiguredDesktop(
    {
      action: "terminal-search",
      scope: "terminal",
      kind: "bind",
      allowProgramInput: true,
      trigger: { kind: "character", key: "v", modifiers: ["Control"] },
    },
    "macos",
  );
  const search = vi.fn();
  function Terminal() {
    useShortcut("terminal-search", search);
    return <textarea aria-label="终端输入" />;
  }
  const input = render(<Terminal />).getByRole("textbox");
  const detach = registerTerminalComposition(
    input,
    () => false,
    () => true,
  );
  try {
    input.focus();
    const event = new KeyboardEvent("keydown", {
      key: "v",
      code: "KeyV",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    expect(fireEvent(input, event)).toBe(false);
    expect(search).toHaveBeenCalledTimes(1);
    expect(isForwardedHostKey(event)).toBe(false);
  } finally {
    detach();
    stop();
  }
});

test.each(["Macintosh", "Linux", "Windows"])(
  "桌面 %s 的 Ctrl+V 交给终端粘贴流程，不转发给程序",
  (ua) => {
    const platform = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
    const stop = startShortcuts({
      shortcuts: { sync: async () => {}, result: async () => {}, onCommand: () => () => {} },
    });
    const input = render(<textarea aria-label="终端输入" />).getByRole("textbox");
    const detach = registerTerminalComposition(
      input,
      () => false,
      () => true,
    );
    try {
      input.focus();
      const forwarded = (key: string, code: string) => {
        const event = new KeyboardEvent("keydown", {
          key,
          code,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        });
        expect(fireEvent(input, event)).toBe(true);
        return isForwardedHostKey(event);
      };
      expect(forwarded("k", "KeyV")).toBe(false);
      expect(forwarded("v", "KeyC")).toBe(false);
      expect(forwarded("v", "KeyV")).toBe(false);
    } finally {
      detach();
      stop();
      platform.mockRestore();
    }
  },
);

test("输出区的精确 Enter 交给终端焦点规则，即使工作台重绑了 Enter", () => {
  const stop = startConfiguredDesktop({
    action: "toggle-sidebar",
    scope: "workbench",
    kind: "bind",
    trigger: { kind: "named", key: "Enter", modifiers: [] },
  });
  const toggle = vi.fn();
  function Workbench() {
    useShortcut("toggle-sidebar", toggle);
    return <div role="region" aria-label="终端画面" tabIndex={0} />;
  }
  const { getByRole } = render(<Workbench />);
  const output = getByRole("region", { name: "终端画面" });
  const detach = registerTerminalComposition(output, () => false);
  try {
    output.focus();
    const reachesTerminal = vi.fn();
    output.addEventListener("keydown", reachesTerminal);
    fireEvent.keyDown(output, { key: "Enter", code: "Enter" });
    expect(reachesTerminal).toHaveBeenCalledTimes(1);
    expect(toggle).not.toHaveBeenCalled();
  } finally {
    detach();
    stop();
  }
});

test("工作台绑定了裸字母 A 时，已有面板的搜索框仍可输入 a", () => {
  const stop = startConfiguredDesktop({
    action: "command-palette",
    scope: "workbench",
    kind: "bind",
    trigger: { kind: "character", key: "a", modifiers: [] },
  });
  const toggle = vi.fn();
  function Workbench() {
    useShortcut("command-palette", toggle);
    return (
      <section role="dialog" aria-label="命令面板" data-command-palette>
        <input aria-label="搜索命令" />
      </section>
    );
  }
  try {
    const { getByRole } = render(<Workbench />);
    const field = getByRole("textbox", { name: "搜索命令" });
    field.focus();
    const reachesSearch = vi.fn();
    field.addEventListener("keydown", reachesSearch);
    fireEvent.keyDown(field, { key: "a", code: "KeyA" });
    expect(reachesSearch).toHaveBeenCalledTimes(1);
    expect(toggle).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

test.each(["iPad", "iPhone"])("%s Web 保留 Apple 分屏默认键及提示", (device) => {
  const userAgent = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue(`Mozilla/5.0 (${device}; CPU OS 18_0) AppleWebKit/605.1.15 Safari/604.1`);
  const stop = startShortcuts(undefined);
  const right = vi.fn();
  const down = vi.fn();
  function Workbench() {
    useShortcut("split-right", right);
    useShortcut("split-down", down);
    return (
      <>
        <div>{useShortcutHint("split-right")}</div>
        <div>{useShortcutHint("split-down")}</div>
        <textarea data-terminal-input-active aria-label="终端输入" />
      </>
    );
  }
  try {
    const { getByLabelText, getByText } = render(<Workbench />);
    const field = getByLabelText("终端输入");
    field.focus();
    const base = { code: "KeyD", metaKey: true };
    expect(fireEvent.keyDown(field, { ...base, key: "d" })).toBe(false);
    expect(fireEvent.keyUp(field, { ...base, key: "d" })).toBe(false);
    expect(fireEvent.keyDown(field, { ...base, key: "D", shiftKey: true })).toBe(false);
    expect(fireEvent.keyUp(field, { ...base, key: "D", shiftKey: true })).toBe(false);
    expect(right).toHaveBeenCalledTimes(1);
    expect(down).toHaveBeenCalledTimes(1);
    expect(getByText("⌘D")).toBeVisible();
    expect(getByText("⇧⌘D")).toBeVisible();
  } finally {
    stop();
    userAgent.mockRestore();
  }
});

test("动作集合变了但这条提示没变时，读提示的组件不重渲染（SIGO-296）", async () => {
  const stop = startShortcuts(undefined);
  let renders = 0;
  function Hint() {
    return <div>{useShortcutHint("split-right")}</div>;
  }
  function Pane({ id }: { id: "previous-pane" | "next-pane" }) {
    useShortcut(id, () => undefined);
    return null;
  }
  // Identical element reference: React skips it on parent re-render, leaving only its subscription to trigger re-renders.
  const hint = (
    <Profiler id="hint" onRender={() => (renders += 1)}>
      <Hint />
    </Profiler>
  );
  try {
    const { rerender } = render(
      <>
        {hint}
        <Pane id="previous-pane" />
      </>,
    );
    await waitFor(() => expect(renders).toBeGreaterThan(0));
    const before = renders;
    // Switching Spaces changes a batch of workbench shortcut targets: the action set changes and bindings recompute once.
    rerender(
      <>
        {hint}
        <Pane id="next-pane" />
      </>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(renders).toBe(before);
  } finally {
    stop();
  }
});

test.each([
  { ua: "Macintosh", label: "⌃`", reboundLabel: "⌃⇧Y" },
  { ua: "Windows", label: "Ctrl+`", reboundLabel: "Ctrl+Shift+Y" },
  { ua: "Linux", label: "Ctrl+`", reboundLabel: "Ctrl+Shift+Y" },
])(
  "Desktop $ua toggles Scratch on Ctrl+`, allows toggle inside .scratch-sheet, blocks modal dialogs, and applies rebinding",
  async ({ ua, label, reboundLabel }) => {
    const platformName = ua === "Macintosh" ? "macos" : ua === "Windows" ? "windows" : "linux";
    const storageKey = `sigo:keyboard:desktop:${platformName}`;
    const previous = localStorage.getItem(storageKey);
    const userAgent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
    const source = new EventTarget();
    Object.defineProperty(source, "getLayoutMap", {
      value: async () =>
        new Map([
          ["Backquote", "`"],
          ["KeyY", "y"],
        ]),
    });
    Object.defineProperty(navigator, "keyboard", { value: source, configurable: true });
    const sync = vi.fn(async (_snapshot: DesktopShortcutSnapshot) => {});
    const stop = startShortcuts({
      shortcuts: { sync, result: async () => {}, onCommand: () => () => {} },
    });
    const toggle = vi.fn();
    function Workbench() {
      useShortcut("toggle-scratch", toggle);
      return (
        <>
          <textarea data-terminal-input-active aria-label="Main terminal input" />
          <section role="dialog" className="scratch-sheet" aria-label="Scratch">
            <textarea data-terminal-input-active aria-label="Scratch terminal input" />
          </section>
          <section role="dialog" aria-label="Settings dialog">
            <input aria-label="Settings field" />
          </section>
        </>
      );
    }
    try {
      const { getByLabelText } = render(<Workbench />);
      const mainInput = getByLabelText("Main terminal input");
      const scratchInput = getByLabelText("Scratch terminal input");
      const settingsField = getByLabelText("Settings field");
      const snapshot = () => sync.mock.calls.at(-1)?.[0];

      mainInput.focus();
      await waitFor(() =>
        expect(snapshot()).toMatchObject({
          scope: "terminal",
          available: expect.arrayContaining(["toggle-scratch"]),
          menu: expect.arrayContaining([
            { action: "toggle-scratch", menu: "view", title: "Toggle Scratch", labels: [label] },
          ]),
        }),
      );

      const ctrlBackquote = { key: "`", code: "Backquote", ctrlKey: true };
      expect(fireEvent.keyDown(mainInput, ctrlBackquote)).toBe(false);
      expect(fireEvent.keyUp(mainInput, ctrlBackquote)).toBe(false);
      expect(toggle).toHaveBeenCalledTimes(1);

      scratchInput.focus();
      await waitFor(() =>
        expect(snapshot()).toMatchObject({
          scope: "terminal",
          available: expect.arrayContaining(["toggle-scratch"]),
        }),
      );
      expect(fireEvent.keyDown(scratchInput, ctrlBackquote)).toBe(false);
      expect(fireEvent.keyUp(scratchInput, ctrlBackquote)).toBe(false);
      expect(toggle).toHaveBeenCalledTimes(2);

      settingsField.focus();
      await waitFor(() => expect(snapshot()?.available).not.toContain("toggle-scratch"));
      expect(fireEvent.keyDown(settingsField, ctrlBackquote)).toBe(true);
      expect(toggle).toHaveBeenCalledTimes(2);

      localStorage.setItem(
        storageKey,
        JSON.stringify({
          version: 3,
          host: "desktop",
          platform: platformName,
          autoCopy: false,
          bindings: [
            {
              action: "toggle-scratch",
              scope: "terminal",
              kind: "bind",
              trigger: { kind: "character", key: "y", modifiers: ["Control", "Shift"] },
            },
          ],
        }),
      );
      window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));

      mainInput.focus();
      await waitFor(() =>
        expect(snapshot()?.menu).toContainEqual({
          action: "toggle-scratch",
          menu: "view",
          title: "Toggle Scratch",
          labels: [reboundLabel],
        }),
      );

      const oldEvent = new KeyboardEvent("keydown", {
        ...ctrlBackquote,
        bubbles: true,
        cancelable: true,
      });
      expect(fireEvent(mainInput, oldEvent)).toBe(true);
      expect(isForwardedHostKey(oldEvent)).toBe(true);
      expect(toggle).toHaveBeenCalledTimes(2);

      const rebound = { key: "Y", code: "KeyY", ctrlKey: true, shiftKey: true };
      expect(fireEvent.keyDown(mainInput, rebound)).toBe(false);
      expect(fireEvent.keyUp(mainInput, rebound)).toBe(false);
      expect(toggle).toHaveBeenCalledTimes(3);
    } finally {
      stop();
      Reflect.deleteProperty(navigator, "keyboard");
      userAgent.mockRestore();
      if (previous === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, previous);
    }
  },
);

test("palette, custom key, and native menu all run the registered toggle-sidebar Command (SIGO-735)", async () => {
  const platform = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
  const key = "sigo:keyboard:desktop:macos";
  const previous = localStorage.getItem(key);
  // A binding stored under the legacy ShortcutId keeps working once the action is a Command.
  localStorage.setItem(
    key,
    JSON.stringify({
      version: 3,
      host: "desktop",
      platform: "macos",
      autoCopy: false,
      bindings: [
        {
          action: "toggle-sidebar",
          scope: "workbench",
          kind: "bind",
          trigger: { kind: "character", key: "y", modifiers: ["Control", "Meta"] },
        },
      ],
    }),
  );
  const source = new EventTarget();
  Object.defineProperty(source, "getLayoutMap", {
    value: async () =>
      new Map([
        ["KeyB", "b"],
        ["KeyY", "y"],
      ]),
  });
  Object.defineProperty(navigator, "keyboard", { value: source, configurable: true });
  const command = WORKBENCH_COMMANDS.get("toggle-sidebar");
  if (!command) throw new Error("toggle-sidebar must be a registered Command");
  const commandRun = vi.spyOn(command, "run");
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
  const toggle = vi.fn();
  function Sidebar() {
    useShortcut("toggle-sidebar", toggle);
    return <button type="button">Collapse sidebar</button>;
  }
  try {
    const { getByRole } = render(<Sidebar />);
    const button = getByRole("button", { name: "Collapse sidebar" });
    button.focus();
    const snapshot = () => sync.mock.calls.at(-1)?.[0];
    await waitFor(() => expect(snapshot()?.available).toContain("toggle-sidebar"));
    expect(snapshot()?.menu).toContainEqual({
      action: "toggle-sidebar",
      menu: "view",
      title: "Collapse sidebar",
      labels: ["⌃⌘Y"],
    });

    // Palette path.
    expect(runShortcut("toggle-sidebar")).toBe(true);
    // Effective custom key; the replaced default no longer runs it.
    const custom = { key: "y", code: "KeyY", metaKey: true, ctrlKey: true };
    expect(fireEvent.keyDown(button, custom)).toBe(false);
    expect(fireEvent.keyUp(button, custom)).toBe(false);
    const replaced = { key: "b", code: "KeyB", metaKey: true };
    fireEvent.keyDown(button, replaced);
    fireEvent.keyUp(button, replaced);
    // Native menu path.
    const { document, generation } = snapshot()!;
    deliver({ document, generation, request: 1, action: "toggle-sidebar" });
    await waitFor(() =>
      expect(result).toHaveBeenCalledWith(
        expect.objectContaining({ request: 1, outcome: "executed" }),
      ),
    );
    expect(toggle).toHaveBeenCalledTimes(3);
    expect(commandRun).toHaveBeenCalledTimes(3);
  } finally {
    stop();
    commandRun.mockRestore();
    platform.mockRestore();
    Reflect.deleteProperty(navigator, "keyboard");
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  }
});
