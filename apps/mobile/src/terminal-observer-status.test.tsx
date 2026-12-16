import { act, createElement, Fragment, useImperativeHandle, type ReactNode, type Ref } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EnvironmentError } from "./environment-api.ts";
import { AccessRefused, type AccessRefusal } from "./environment/join.ts";
import { terminalFontSizeStore } from "./storage/preferences-storage.ts";
import { openTerminalChannel } from "./terminal-channel.ts";

const mounts = vi.hoisted(() => ({ count: 0 }));
/** A hardware keyboard the tests attach and detach. */
const hardwareKeyboard = vi.hoisted(() => {
  const listeners = new Set<(event: unknown) => void>();
  const state = { connected: false };
  return {
    native: {
      isConnected: () => state.connected,
      addListener: (_name: "onChange", listener: (event: unknown) => void) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
    },
    set(connected: boolean) {
      state.connected = connected;
      for (const listener of listeners) listener({ connected });
    },
  };
});
const tools = vi.hoisted(() => ({ open: vi.fn() }));
/** System keyboard events (`Keyboard.addListener`): `emit("keyboardWillShow")` plays one event to every listener. */
const keyboard = vi.hoisted(() => {
  const listeners = new Map<string, Set<() => void>>();
  return {
    addListener(event: string, listener: () => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return { remove: () => set.delete(listener) };
    },
    isVisible: () => false,
    emit(event: string) {
      for (const listener of listeners.get(event) ?? []) listener();
    },
  };
});
const { previewLink, readObserverSnapshot, openURL, writeTerminal, scrollToOffset } = vi.hoisted(
  () => ({
    previewLink:
      vi.fn<(title: string, message: string, buttons: { onPress?: () => void }[]) => void>(),
    writeTerminal: vi.fn<() => Promise<string | undefined>>(),
    readObserverSnapshot: vi.fn<() => Promise<string | null>>(),
    openURL: vi.fn(async (_url: string) => undefined),
    scrollToOffset: vi.fn(),
  }),
);

vi.mock("react-native-reanimated", async () => {
  const { createReanimatedMock } = await import("./test/reanimated.ts");
  return createReanimatedMock();
});

vi.mock("react-native-gesture-handler", () => ({
  usePinchGesture: (gesture: unknown) => gesture,
  GestureDetector: "GestureDetector",
}));

vi.mock("react-native-quick-base64", () => ({
  toByteArray: (data: string) => Uint8Array.from(Buffer.from(data, "base64")),
  fromByteArray: (data: Uint8Array) => Buffer.from(data).toString("base64"),
}));
vi.mock("./hardware-keyboard.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./hardware-keyboard.ts")>();
  const signal = actual.createHardwareKeyboardSignal(hardwareKeyboard.native);
  return {
    ...actual,
    hardwareKeyboard: signal,
    useHardwareKeyboard: () => actual.useHardwareKeyboard(signal),
  };
});
vi.mock("./terminal-system-paste.tsx", () => ({ TerminalSystemPaste: "TerminalSystemPaste" }));

vi.mock("expo", async () => {
  const { createElement, forwardRef, useEffect, useImperativeHandle } = await import("react");
  return {
    requireNativeView: () =>
      forwardRef(function NativeTerminal(props: Record<string, unknown>, ref) {
        useEffect(() => {
          mounts.count += 1;
        }, []);
        useImperativeHandle(
          ref,
          () => ({
            write: writeTerminal,
            viewportText: async () => "",
            readObserverSnapshot,
          }),
          [],
        );
        return createElement("NativeTerminal", { ...props, testID: "native-terminal" });
      }),
  };
});

vi.mock("react-native", () => ({
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => undefined }),
    announceForAccessibility: vi.fn(),
    isReduceMotionEnabled: async () => true,
  },
  ActivityIndicator: "ActivityIndicator",
  Alert: { alert: previewLink },
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
  BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
  Keyboard: keyboard,
  FlatList: ({
    data,
    renderItem,
    keyExtractor,
    ref,
    ...props
  }: {
    data: unknown[];
    renderItem: (info: { item: unknown; index: number }) => ReactNode;
    keyExtractor: (item: unknown) => string;
    ref?: Ref<unknown>;
  }) => {
    useImperativeHandle(ref, () => ({ scrollToOffset, scrollToEnd: vi.fn() }));
    return createElement(
      "FlatList",
      props,
      data.map((item, index) => (
        <Fragment key={keyExtractor(item)}>{renderItem({ item, index })}</Fragment>
      )),
    );
  },
  Linking: { openURL },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { absoluteFill: {}, create: (styles: unknown) => styles },
  Text: "Text",
  View: "View",
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("./platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => new Proxy({}, { get: () => "#000" }),
}));
vi.mock("./terminal-channel.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./terminal-channel.ts")>();
  return { ...actual, openTerminalChannel: vi.fn() };
});
// The More menu's state (sheet + copy feedback) is a hook; the in-content glass trigger is only used on iPad and in
// the compact landscape row. `ToolsMenu` carries the props the observer hands the menu.
vi.mock("./terminal-tools-menu.tsx", async () => {
  const { createElement } = await import("react");
  return {
    useTerminalTools: (props: Record<string, unknown>) => ({
      open: tools.open,
      barItem: {
        kind: "button",
        icon: "ellipsis-horizontal",
        accessibilityLabel: "More",
        onPress: tools.open,
      },
      sheet: createElement("ToolsMenu", props),
      feedback: null,
    }),
    TerminalToolsMenu: "ToolsTrigger",
  };
});
vi.mock("./terminal-other-input.tsx", () => ({
  holderLabel: () => "Another device",
  TerminalOtherInput: "OtherInput",
}));
vi.mock("./terminal-link.ts", () => ({ terminalPlaceSubtitle: () => "place" }));
vi.mock("./ui/index.ts", async () => {
  const { createElement } = await import("react");
  const { DEFAULT_TERMINAL_MODES, decodeTerminalModes } =
    await import("./ui/patterns/terminal-key-bar/terminalModes.ts");
  return {
    Button: ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) =>
      createElement("Text", props, children),
    ChatComposer: ({
      header,
      leadingAction,
      footer,
      ...props
    }: { header?: ReactNode; leadingAction?: ReactNode; footer?: ReactNode } & Record<
      string,
      unknown
    >) => createElement("ChatComposer", props, header, leadingAction, footer),
    DEFAULT_TERMINAL_MODES,
    decodeTerminalModes,
    Divider: "Divider",
    Spinner: "Spinner",
    StatePanel: "StatePanel",
    Tag: ({ children }: { children?: ReactNode }) => createElement("Text", null, children),
    TerminalKeyBar: "TerminalKeyBar",
    TERMINAL_KEY_PAGES: [
      { id: "common", keys: [] },
      { id: "control", keys: [] },
      { id: "symbols", keys: [] },
    ],
    Callout: ({ children, testID }: { children?: ReactNode; testID?: string }) =>
      createElement("Text", { testID }, children),
  };
});

import {
  byTestID,
  channel,
  controlEvent,
  createRoot,
  dataEvent,
  environment,
  flush,
  Harness,
  layoutTerminal,
  openTerminal,
  openWith,
  resizeEvent,
  TerminalStream,
  textOf,
  toolsMenu,
} from "./test/terminal-observer-harness.tsx";

describe("TerminalObserver 断线保帧", () => {
  beforeEach(() => {
    mounts.count = 0;
    terminalFontSizeStore.clear();
    readObserverSnapshot.mockReset().mockResolvedValue(null);
    openURL.mockClear();
    previewLink.mockClear();
    scrollToOffset.mockClear();
    writeTerminal.mockReset().mockResolvedValue(undefined);
    for (const fn of Object.values(channel)) fn.mockClear();
    channel.take.mockReset();
    vi.mocked(openTerminalChannel).mockReset();
  });

  it("观察宽终端时，横向滚动和布局变化更新视口提示，不发送接管或尺寸命令", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() => renderer.render(<Harness environment={environment()} onAccessRequired={vi.fn()} />));
    await openTerminal(renderer);
    layoutTerminal(renderer);
    const horizontal = () =>
      renderer.container.queryAll((node) => node.type === "ScrollView" && node.props.horizontal)[0];
    const position = () =>
      renderer.container.queryAll((node) => node.props.testID === "terminal-viewport-position");
    act(() => {
      stream.push(controlEvent("other"));
      stream.push({ kind: "resize", cols: 80, rows: 8 });
      stream.push(dataEvent);
    });
    await flush();
    act(() =>
      byTestID(renderer, "native-terminal").props.onResize({
        nativeEvent: { cols: 80, rows: 8, cellWidth: 8, cellHeight: 16, pixel: 1 },
      }),
    );
    await flush();
    expect(position()).toHaveLength(0);

    act(() => horizontal()?.props.onContentSizeChange?.(644, 136));
    expect(position()[0]?.props.accessibilityLabel).toBe(
      "Viewport position: left, 80 columns total",
    );

    act(() => horizontal()?.props.onScroll?.({ nativeEvent: { contentOffset: { x: 242 } } }));
    expect(position()[0]?.props.accessibilityLabel).toBe(
      "Viewport position: middle, 80 columns total",
    );
    act(() => horizontal()?.props.onScroll?.({ nativeEvent: { contentOffset: { x: 484 } } }));
    expect(position()[0]?.props.accessibilityLabel).toBe(
      "Viewport position: right, 80 columns total",
    );

    act(() =>
      horizontal()?.props.onLayout({
        nativeEvent: { layout: { x: 0, y: 0, width: 642, height: 128 } },
      }),
    );
    expect(position()).toHaveLength(0);
    act(() =>
      horizontal()?.props.onLayout({
        nativeEvent: { layout: { x: 0, y: 0, width: 680, height: 128 } },
      }),
    );
    expect(position()).toHaveLength(0);
    layoutTerminal(renderer);
    expect(position()[0]?.props.accessibilityLabel).toBe(
      "Viewport position: left, 80 columns total",
    );

    act(() => stream.push({ kind: "resize", cols: 120, rows: 8 }));
    await flush();
    act(() => {
      byTestID(renderer, "native-terminal").props.onResize({
        nativeEvent: { cols: 120, rows: 8, cellWidth: 8, cellHeight: 16, pixel: 1 },
      });
      horizontal()?.props.onContentSizeChange?.(964, 136);
      horizontal()?.props.onScroll?.({ nativeEvent: { contentOffset: { x: 0 } } });
    });
    await flush();
    expect(position()[0]?.props.accessibilityLabel).toBe(
      "Viewport position: left, 120 columns total",
    );
    expect(channel.take).not.toHaveBeenCalled();
    expect(channel.input).not.toHaveBeenCalled();
    act(() => stream.end());
    await flush();
    expect(position()).toHaveLength(0);
  });

  it("流结束后保留原生终端不重挂，草稿可见且发送禁用，不自动重放", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    const onAccessRequired = vi.fn<(reason?: AccessRefusal) => void>();
    act(() => renderer.render(<Harness environment={env} onAccessRequired={onAccessRequired} />));
    await openTerminal(renderer);

    act(() => {
      stream.push(controlEvent());
      stream.push(resizeEvent);
      stream.push(dataEvent);
    });
    await flush();
    act(() => stream.end());
    await flush();

    expect(mounts.count).toBe(1);
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-connection-banner"),
    ).toHaveLength(0);
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-draft-notice"),
    ).toHaveLength(0);
    const composer = byTestID(renderer, "terminal-composer");
    expect(composer.props.value).toBe("kept draft");
    expect(composer.props.readOnly).toBe(false);
    expect(composer.props.ready).toBe(false);
    expect(composer.props.statusLabel).toBeUndefined();
    expect(composer.props.sendLabel).toBe("Send, unavailable until connection is restored");
    // Draft stays editable during transient disconnect while Send stays blocked.
    act(() => (composer.props.onChangeText as (value: string) => void)("edited while offline"));
    expect(byTestID(renderer, "terminal-composer").props.value).toBe("edited while offline");
    act(() => (composer.props.onSend as () => void)());
    expect(channel.input).not.toHaveBeenCalled();
    expect(onAccessRequired).not.toHaveBeenCalled();
  });

  it("shows the centered opening status until the first terminal frame arrives", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() => renderer.render(<Harness environment={environment()} onAccessRequired={vi.fn()} />));
    const opening = byTestID(renderer, "terminal-loading");
    expect(textOf(opening)).toBe("Opening terminal...");
    expect(opening.props).toMatchObject({
      accessible: true,
      accessibilityLabel: "Opening terminal...",
      accessibilityRole: "progressbar",
      accessibilityState: { busy: true },
    });
    await openTerminal(renderer);
    act(() => stream.push(resizeEvent));
    await flush();
    expect(textOf(byTestID(renderer, "terminal-loading"))).toBe("Opening terminal...");
    act(() => stream.push({ kind: "data", data: new Uint8Array() }));
    await flush();
    expect(byTestID(renderer, "terminal-loading")).toBeDefined();

    act(() => stream.push(dataEvent));
    await flush();
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-loading"),
    ).toHaveLength(0);
    expect(mounts.count).toBe(1);
    act(() => renderer.unmount());
  });

  it("shows honest empty state without prior frame when initial connection fails", async () => {
    vi.mocked(openTerminalChannel).mockImplementation(
      openWith(async function* () {
        yield* [];
        throw new Error("network down");
      }),
    );
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <Harness environment={environment()} onAccessRequired={vi.fn()} initialDraft="" />,
      ),
    );
    await openTerminal(renderer);

    expect(textOf(byTestID(renderer, "terminal-connection-banner"))).toContain(
      "Could not open terminal",
    );
    const emptyFrame = byTestID(renderer, "terminal-no-frame");
    expect(emptyFrame.props.title).toBe("No terminal frame yet");
    expect(emptyFrame.props.message).toContain(
      "Initial connection failed and there is no previous frame to show.",
    );
    const composer = byTestID(renderer, "terminal-composer");
    expect(composer.props.readOnly).toBe(false);
    expect(composer.props.ready).toBe(false);
    expect(composer.props.statusLabel).toBeUndefined();
    expect(
      renderer.container.queryAll((element) => element.props.testID === "terminal-draft-notice"),
    ).toHaveLength(0);
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-loading"),
    ).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("keeps an opening interruption quiet during the grace period", async () => {
    const initial = new TerminalStream();
    const retry = new TerminalStream();
    vi.mocked(openTerminalChannel)
      .mockImplementationOnce(openWith(() => initial.events()))
      .mockImplementation(openWith(() => retry.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    env.join.mockImplementation(() => new Promise(() => undefined));
    const onAccessRequired = vi.fn();
    act(() => renderer.render(<Harness environment={env} onAccessRequired={onAccessRequired} />));
    await openTerminal(renderer);
    act(() => initial.end());
    await flush();
    expect(env.join).toHaveBeenCalledOnce();
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-no-frame"),
    ).toHaveLength(0);

    act(() =>
      renderer.render(
        <Harness environment={env} onAccessRequired={onAccessRequired} reconnectToken={1} />,
      ),
    );
    await flush();
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-loading"),
    ).toHaveLength(0);
    expect(byTestID(renderer, "terminal-composer").props.statusLabel).toBeUndefined();
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-draft-notice"),
    ).toHaveLength(0);
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-connection-banner"),
    ).toHaveLength(0);
    expect(mounts.count).toBe(1);
    act(() => renderer.unmount());
  });

  it("重连换 token 后仍复用同一个原生终端，且不会自动发送草稿", async () => {
    const first = new TerminalStream();
    let current = first;
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => current.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    const onAccessRequired = vi.fn<(reason?: AccessRefusal) => void>();
    act(() => renderer.render(<Harness environment={env} onAccessRequired={onAccessRequired} />));
    await openTerminal(renderer);
    act(() => {
      first.push(controlEvent());
      first.push(resizeEvent);
      first.push(dataEvent);
    });
    await flush();
    act(() => first.end());
    await flush();
    expect(mounts.count).toBe(1);

    const second = new TerminalStream();
    current = second;
    act(() =>
      renderer.render(
        <Harness environment={env} onAccessRequired={onAccessRequired} reconnectToken={1} />,
      ),
    );
    act(() => {
      second.push(controlEvent());
      second.push(resizeEvent);
      second.push(dataEvent);
    });
    await flush();

    expect(mounts.count).toBe(1);
    expect(
      renderer.container.queryAll(
        (element) => element.props.testID === "terminal-connection-banner",
      ),
    ).toHaveLength(0);
    expect(byTestID(renderer, "terminal-composer").props.sendLabel).toBe("Send");
    expect(byTestID(renderer, "terminal-composer").props.statusLabel).toBeUndefined();
    expect(channel.input).not.toHaveBeenCalled();
  });

  it.each([
    ["AccessRefused", () => new AccessRefused("device_revoked"), ["device_revoked"]],
    ["401", () => new EnvironmentError(401), []],
  ])("流正常结束但访问被拒（%s）交给拒绝页，不当普通断线", async (_label, failure, args) => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    env.join.mockRejectedValue(failure());
    const onAccessRequired = vi.fn<(reason?: AccessRefusal) => void>();
    act(() => renderer.render(<Harness environment={env} onAccessRequired={onAccessRequired} />));
    await openTerminal(renderer);
    act(() => {
      stream.push(controlEvent());
      stream.push(resizeEvent);
      stream.push(dataEvent);
    });
    await flush();
    act(() => stream.end());
    await flush();

    expect(onAccessRequired).toHaveBeenCalledTimes(1);
    expect(onAccessRequired.mock.calls[0]).toEqual(args);
  });

  it("终端失效且草稿为空时不渲染草稿提示，也不摆可编辑输入栏", async () => {
    vi.mocked(openTerminalChannel).mockImplementation(
      openWith(async function* () {
        yield* [];
        throw new EnvironmentError(404);
      }),
    );
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <Harness environment={environment()} onAccessRequired={vi.fn()} initialDraft="" />,
      ),
    );
    await openTerminal(renderer);

    expect(
      renderer.container.queryAll((element) => element.props.testID === "terminal-draft-notice"),
    ).toHaveLength(0);
    expect(
      renderer.container.queryAll((element) => element.props.testID === "terminal-composer"),
    ).toHaveLength(0);
    expect(byTestID(renderer, "terminal-no-frame").props.message).toContain(
      "Return to Spaces to reopen it.",
    );
  });

  it("终端失效时提示条用独立文案，不说「重连后」", async () => {
    vi.mocked(openTerminalChannel).mockImplementation(
      openWith(async function* () {
        yield* [];
        throw new EnvironmentError(404);
      }),
    );
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() => renderer.render(<Harness environment={environment()} onAccessRequired={vi.fn()} />));
    await openTerminal(renderer);

    const notice = textOf(byTestID(renderer, "terminal-draft-notice"));
    expect(notice).toContain("This terminal is no longer available");
    expect(notice).toContain("return to Spaces");
    expect(notice).not.toContain("After reconnecting");
    expect(notice).not.toContain("Unsent");
  });

  it("keeps a non-editable draft when terminal is unavailable and states it will not be replayed", async () => {
    vi.mocked(openTerminalChannel).mockImplementation(
      openWith(async function* () {
        yield* [];
        throw new EnvironmentError(404);
      }),
    );
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() => renderer.render(<Harness environment={environment()} onAccessRequired={vi.fn()} />));
    await openTerminal(renderer);

    const composer = byTestID(renderer, "terminal-composer");
    expect(composer.props.value).toBe("kept draft");
    expect(composer.props.readOnly).toBe(true);
    expect(composer.props.statusLabel).toBe("Unsent");
    expect(composer.props.placeholder).toContain("Terminal unavailable");
    expect(composer.props.sendLabel).toBe("Send, terminal unavailable");
    expect(textOf(byTestID(renderer, "terminal-draft-notice"))).toContain(
      "will not be replayed automatically",
    );
    act(() => (composer.props.onSend as () => void)());
    expect(channel.input).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it("断线后仍能读取保留的最后画面，已打开的文字面板不被收起", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() => renderer.render(<Harness environment={environment()} onAccessRequired={vi.fn()} />));
    await openTerminal(renderer);
    act(() => {
      stream.push(controlEvent());
      stream.push(resizeEvent);
      stream.push(dataEvent);
    });
    await flush();

    expect(toolsMenu(renderer).props.onReadScreen).toEqual(expect.any(Function));
    act(() => (toolsMenu(renderer).props.onReadScreen as () => void)());
    await flush();
    expect(
      renderer.container.queryAll((element) => element.props.accessibilityViewIsModal === true),
    ).toHaveLength(1);

    act(() => stream.end());
    await flush();
    // After disconnecting, the menu can still read screen and the panel stays open so screen-reader users can inspect the last frame.
    expect(toolsMenu(renderer).props.onReadScreen).toEqual(expect.any(Function));
    expect(
      renderer.container.queryAll((element) => element.props.accessibilityViewIsModal === true),
    ).toHaveLength(1);
  });
});
