import type { ShortcutOverride } from "@sigo/keymap";
import type { DesktopShortcutSnapshot } from "@sigo/keymap/desktop-contract";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { Profiler, useRef } from "react";
import { expect, test, vi } from "vitest";

import {
  consumeNativePaste,
  isForwardedHostKey,
  registerTerminalComposition,
  runShortcut,
  startShortcuts,
  useShortcut,
  useShortcutHint,
} from "./shortcuts.ts";
import { WORKBENCH_COMMANDS } from "./workbench-commands.ts";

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

test("a native menu command cannot follow focus into another view of the same terminal", async () => {
  const platform = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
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
  const pasteLayout = vi.fn();
  const pasteScratch = vi.fn();
  function Terminal({ name, paste }: { name: string; paste: () => void }) {
    const viewport = useRef<HTMLDivElement>(null);
    useShortcut("paste", paste, { viewport, target: "same-terminal" });
    return (
      <div ref={viewport}>
        <textarea aria-label={name} data-terminal-input-active />
      </div>
    );
  }
  function Views({ canRedraw }: { canRedraw: boolean }) {
    useShortcut("redraw-terminal", () => {}, { available: canRedraw });
    return (
      <>
        <Terminal name="Layout input" paste={pasteLayout} />
        <Terminal name="Scratch input" paste={pasteScratch} />
      </>
    );
  }
  try {
    const view = render(<Views canRedraw={false} />);
    const layout = view.getByRole("textbox", { name: "Layout input" });
    const scratch = view.getByRole("textbox", { name: "Scratch input" });
    const snapshot = () => sync.mock.calls.at(-1)?.[0];
    layout.focus();
    await waitFor(() => expect(snapshot()?.available).toContain("paste"));
    const source = snapshot();
    if (!source) throw new Error("Missing native menu snapshot");
    view.rerender(<Views canRedraw />);
    await waitFor(() => expect(snapshot()?.available).toContain("redraw-terminal"));
    deliver({
      document: source.document,
      generation: source.generation,
      request: 1,
      action: "paste",
    });
    expect(result).toHaveBeenCalledWith(expect.objectContaining({ outcome: "executed" }));
    expect(pasteLayout).toHaveBeenCalledTimes(1);

    // Redundant focus events on the same terminal view (such as X11/Xvfb window activation) must not invalidate an in-flight menu command.
    const syncCount = sync.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    layout.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    deliver({
      document: source.document,
      generation: source.generation,
      request: 2,
      action: "paste",
    });
    expect(result).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: "executed" }));
    expect(pasteLayout).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledTimes(syncCount);

    // Route normalization (such as adding the core and space query) keeps the same focused terminal view, so an
    // in-flight menu command still targets what the user saw.
    const url = window.location.href;
    window.history.replaceState(null, "", "?core=probe-core&space=probe-space");
    deliver({
      document: source.document,
      generation: source.generation,
      request: 3,
      action: "paste",
    });
    window.history.replaceState(null, "", url);
    expect(result).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: "executed" }));
    expect(pasteLayout).toHaveBeenCalledTimes(3);

    scratch.focus();
    deliver({
      document: source.document,
      generation: source.generation,
      request: 4,
      action: "paste",
    });
    expect(result).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: "stale" }));
    const command = { key: "v", code: "KeyV", metaKey: true };
    fireEvent.keyDown(scratch, command);
    fireEvent.keyUp(scratch, command);
    expect(pasteLayout).toHaveBeenCalledTimes(3);
    expect(pasteScratch).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    focused.mockRestore();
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
  { ua: "Macintosh", label: "⌘J", reboundLabel: "⌃⇧Y" },
  { ua: "Windows", label: "Ctrl+`", reboundLabel: "Ctrl+Shift+Y" },
  { ua: "Linux", label: "Ctrl+`", reboundLabel: "Ctrl+Shift+Y" },
])(
  "Desktop $ua toggles Scratch on its default chord (Cmd+J on macOS, Ctrl+` elsewhere), allows toggle inside .scratch-sheet, blocks modal dialogs, and applies rebinding",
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
          ["KeyJ", "j"],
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

      const ctrlBackquote =
        ua === "Macintosh"
          ? { key: "j", code: "KeyJ", metaKey: true }
          : { key: "`", code: "Backquote", ctrlKey: true };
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

test("Desktop publishes dynamic View menu titles for toggle-right-panel and routes Cmd+Option+B and Ctrl+Alt+B", async () => {
  for (const { userAgent, keyPress, expectedLabel } of [
    {
      userAgent: "Macintosh",
      keyPress: { key: "∫", code: "KeyB", metaKey: true, altKey: true },
      expectedLabel: "⌥⌘B",
    },
    {
      userAgent: "Windows",
      keyPress: { key: "b", code: "KeyB", ctrlKey: true, altKey: true },
      expectedLabel: "Ctrl+Alt+B",
    },
  ]) {
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
    const source = new EventTarget();
    Object.defineProperty(source, "getLayoutMap", {
      value: async () => new Map([["KeyB", "b"]]),
    });
    Object.defineProperty(navigator, "keyboard", { value: source, configurable: true });
    const sync = vi.fn(async (_snapshot: DesktopShortcutSnapshot) => {});
    const result = vi.fn(async (_result: unknown) => {});
    const stop = startShortcuts({
      shortcuts: {
        sync,
        result,
        onCommand: () => () => {},
      },
    });
    const toggleRight = vi.fn();
    function Surface({ profile, open }: { profile: "files" | "bot-home" | "none"; open: boolean }) {
      useShortcut("toggle-right-panel", toggleRight, {
        available: profile !== "none",
        rightPanel: { surface: profile, open },
      });
      return <button type="button">Focus target</button>;
    }
    try {
      const { getByRole, rerender, unmount } = render(<Surface profile="files" open={false} />);
      const target = getByRole("button", { name: "Focus target" });
      target.focus();
      const snapshot = () => sync.mock.calls.at(-1)?.[0];

      await waitFor(() =>
        expect(snapshot()?.menu).toContainEqual({
          action: "toggle-right-panel",
          menu: "view",
          title: "Show files",
          labels: [expectedLabel],
        }),
      );
      expect(snapshot()?.available).toContain("toggle-right-panel");

      expect(fireEvent.keyDown(target, keyPress)).toBe(false);
      expect(fireEvent.keyUp(target, keyPress)).toBe(false);
      expect(toggleRight).toHaveBeenCalledTimes(1);

      rerender(<Surface profile="files" open={true} />);
      await waitFor(() =>
        expect(snapshot()?.menu).toContainEqual({
          action: "toggle-right-panel",
          menu: "view",
          title: "Hide files",
          labels: [expectedLabel],
        }),
      );

      rerender(<Surface profile="bot-home" open={false} />);
      await waitFor(() =>
        expect(snapshot()?.menu).toContainEqual({
          action: "toggle-right-panel",
          menu: "view",
          title: "Show Bot home",
          labels: [expectedLabel],
        }),
      );

      rerender(<Surface profile="bot-home" open={true} />);
      await waitFor(() =>
        expect(snapshot()?.menu).toContainEqual({
          action: "toggle-right-panel",
          menu: "view",
          title: "Hide Bot home",
          labels: [expectedLabel],
        }),
      );

      rerender(<Surface profile="none" open={false} />);
      await waitFor(() =>
        expect(snapshot()?.menu).toContainEqual({
          action: "toggle-right-panel",
          menu: "view",
          title: "Toggle right panel",
          labels: [expectedLabel],
        }),
      );
      expect(snapshot()?.available).not.toContain("toggle-right-panel");
      expect(fireEvent.keyDown(target, keyPress)).toBe(true);
      expect(toggleRight).toHaveBeenCalledTimes(1);
      unmount();
    } finally {
      stop();
      Reflect.deleteProperty(navigator, "keyboard");
      ua.mockRestore();
    }
  }
});
