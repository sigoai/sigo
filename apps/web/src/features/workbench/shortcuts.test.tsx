import { fireEvent, render, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { getKeyboardLayout } from "./keyboard-layout.ts";
import {
  consumeFocusKey,
  registerTerminalComposition,
  retainFocusKey,
  runShortcut,
  startShortcuts,
  useShortcut,
  useShortcutTargets,
} from "./shortcuts.ts";
import { SplitRight } from "./testing/shortcuts-helpers.tsx";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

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

  test("a scoped command stays in its owning Workbench", () => {
    const first = createWorkbenchStores();
    const second = createWorkbenchStores();
    const paste = vi.fn();
    function Terminal({ label }: { label: string }) {
      const viewport = useRef<HTMLTextAreaElement>(null);
      useShortcut("paste", paste, { viewport });
      return <textarea ref={viewport} aria-label={label} />;
    }
    const view = render(
      <>
        <WorkbenchStoresProvider stores={first}>
          <Terminal label="First input" />
        </WorkbenchStoresProvider>
        <WorkbenchStoresProvider stores={second}>
          <Terminal label="Second input" />
        </WorkbenchStoresProvider>
      </>,
    );
    view.getByRole("textbox", { name: "Second input" }).focus();
    expect(runShortcut("paste", first)).toBe(false);
    expect(runShortcut("paste", second)).toBe(true);
    expect(paste).toHaveBeenCalledTimes(1);
  });

  test("Web finds output with the default search key and retains custom terminal view bindings", () => {
    const platform = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Linux");
    const storageKey = "sigo:keyboard:web:linux";
    const saved = localStorage.getItem(storageKey);
    stop();
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        version: 3,
        host: "web",
        platform: "linux",
        autoCopy: false,
        bindings: [
          {
            action: "redraw-terminal",
            scope: "terminal",
            kind: "bind",
            allowProgramInput: true,
            trigger: { kind: "physical", code: "F8", modifiers: ["Control"] },
          },
        ],
      }),
    );
    stop = startShortcuts(undefined);
    const search = vi.fn();
    const redraw = vi.fn();
    function Terminal() {
      const viewport = useRef<HTMLDivElement>(null);
      useShortcut("terminal-search", search, { viewport });
      useShortcut("redraw-terminal", redraw, { viewport });
      return (
        <div ref={viewport} tabIndex={0} role="region" aria-label="Terminal screen">
          <textarea aria-label="Terminal input" />
        </div>
      );
    }
    const view = render(<Terminal />);
    const output = view.getByRole("region", { name: "Terminal screen" });
    const input = view.getByRole("textbox", { name: "Terminal input" });
    const detach = registerTerminalComposition(
      output,
      () => false,
      () => document.activeElement === input,
    );
    try {
      output.focus();
      fireEvent.keyDown(output, { key: "F", code: "KeyF", ctrlKey: true, shiftKey: true });
      expect(search).toHaveBeenCalledTimes(1);
      const redrawKey = { key: "F8", code: "F8", ctrlKey: true };
      fireEvent.keyDown(output, redrawKey);
      fireEvent.keyUp(output, redrawKey);
      expect(redraw).toHaveBeenCalledTimes(1);
      input.focus();
      fireEvent.keyDown(input, redrawKey);
      expect(redraw).toHaveBeenCalledTimes(2);
    } finally {
      detach();
      if (saved === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, saved);
      platform.mockRestore();
    }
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
