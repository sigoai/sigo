import { act, createElement, Fragment, useImperativeHandle, type ReactNode, type Ref } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
  flowCapture,
  flush,
  Harness,
  layoutTerminal,
  openTerminal,
  openWith,
  resizeEvent,
  TerminalStream,
  textOf,
  toolsMenu,
  type ObserveEvent,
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

  it("keeps the same source cell under the reader after eviction and reprojection", async () => {
    const history = [
      "earliest",
      "repeat",
      "preceding",
      "repeat",
      "界123456789abcdefghijklmnopqrstuvwxyz",
      ...Array.from({ length: 10 }, (_, index) => `trailing ${index}`),
    ];
    readObserverSnapshot.mockResolvedValue(flowCapture(history));
    const first = new TerminalStream();
    const second = new TerminalStream();
    vi.mocked(openTerminalChannel)
      .mockImplementationOnce(openWith(() => first.events()))
      .mockImplementationOnce(openWith(() => second.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    const render = (reconnectToken: number) =>
      act(() =>
        renderer.render(
          <Harness environment={env} onAccessRequired={vi.fn()} reconnectToken={reconnectToken} />,
        ),
      );
    render(0);
    await openTerminal(renderer);
    layoutTerminal(renderer);
    act(() => {
      first.push(controlEvent("other"));
      first.push(resizeEvent);
      first.push(dataEvent);
    });
    await flush();

    const flow = byTestID(renderer, "terminal-flow");
    const scroll = {
      nativeEvent: {
        contentOffset: { y: 80 },
        contentSize: { height: 256 },
        layoutMeasurement: { height: 128 },
      },
    };
    act(() => {
      flow.props.onScrollBeginDrag(scroll);
      flow.props.onScroll(scroll);
      flow.props.onScrollEndDrag(scroll);
    });

    readObserverSnapshot.mockResolvedValue(flowCapture([...history.slice(1), "new tail"]));
    act(() => first.push(dataEvent));
    await flush();
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 64, animated: false });

    layoutTerminal(renderer, 80);
    await flush();
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 80, animated: false });

    act(() => first.end());
    await flush();
    render(1);
    await flush();

    // A history replay can be split across output records, including within its final mode.
    const writesBeforeReplay = writeTerminal.mock.calls.length;
    const replayPart = (text: string): ObserveEvent => ({
      kind: "data",
      data: new TextEncoder().encode(text),
    });
    readObserverSnapshot.mockResolvedValue(
      flowCapture([...history.slice(2), "new tail", "reconnected tail"]),
    );
    act(() => {
      second.push(controlEvent("other", 2));
      second.push(resizeEvent);
      second.push(replayPart("\x18\x1b[!pnew history\x1b[?90"));
    });
    await flush();
    expect(writeTerminal).toHaveBeenCalledTimes(writesBeforeReplay);
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-connection-banner"),
    ).toHaveLength(0);
    expect(byTestID(renderer, "terminal-composer").props.ready).toBe(false);
    expect(byTestID(renderer, "terminal-composer").props.value).toBe("kept draft");
    expect(textOf(byTestID(renderer, "terminal-flow"))).toContain("new tail");
    expect(textOf(byTestID(renderer, "terminal-flow"))).not.toContain("reconnected tail");
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 80, animated: false });

    act(() => second.push(replayPart("01l\x1b]7501;state=done:")));
    await flush();
    expect(byTestID(renderer, "terminal-composer").props.ready).toBe(false);
    act(() => second.push(replayPart("app=codex\x1b\\")));
    await flush();
    expect(byTestID(renderer, "terminal-composer").props.ready).toBe(true);
    expect(byTestID(renderer, "terminal-composer").props.value).toBe("kept draft");
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 64, animated: false });

    const pinch = renderer.container.queryAll((element) => element.type === "GestureDetector")[0]
      ?.props.gesture;
    expect(pinch).toBeDefined();
    act(() => {
      pinch.onActivate();
      pinch.onUpdate({ scale: 2 });
    });
    await flush();
    expect(textOf(byTestID(renderer, "terminal-font-size"))).toContain("26 pt");
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 256, animated: false });
    act(() => pinch.onFinalize({ canceled: false }));
    expect(terminalFontSizeStore.getState()).toBe(26);
    terminalFontSizeStore.rehydrate();
    expect(terminalFontSizeStore.getState()).toBe(26);

    expect(channel.take).not.toHaveBeenCalled();
    expect(channel.resize).not.toHaveBeenCalled();
    expect(channel.input).not.toHaveBeenCalled();
    act(() => second.end());
    await flush();
  });

  it("follows the live edge across an append and a fresh history window", async () => {
    const first = new TerminalStream();
    const second = new TerminalStream();
    vi.mocked(openTerminalChannel)
      .mockImplementationOnce(openWith(() => first.events()))
      .mockImplementationOnce(openWith(() => second.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    const render = (reconnectToken: number) =>
      act(() =>
        renderer.render(
          <Harness environment={env} onAccessRequired={vi.fn()} reconnectToken={reconnectToken} />,
        ),
      );
    const history = Array.from({ length: 12 }, (_, index) => `line ${index}`);
    readObserverSnapshot.mockResolvedValue(flowCapture(history));
    render(0);
    await openTerminal(renderer);
    layoutTerminal(renderer);
    act(() => {
      first.push(controlEvent("other"));
      first.push(resizeEvent);
      first.push(dataEvent);
    });
    await flush();
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 64, animated: false });

    const scroll = (y: number, height: number) => {
      const flow = byTestID(renderer, "terminal-flow");
      const event = {
        nativeEvent: {
          contentOffset: { y },
          contentSize: { height },
          layoutMeasurement: { height: 128 },
        },
      };
      act(() => {
        flow.props.onScrollBeginDrag(event);
        flow.props.onScrollEndDrag(event);
      });
    };
    scroll(60, 192);
    readObserverSnapshot.mockResolvedValue(flowCapture([...history, "new output"]));
    act(() => first.push(dataEvent));
    await flush();
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 60, animated: false });
    scroll(79.5, 208);

    act(() => first.end());
    await flush();
    render(1);
    await flush();
    readObserverSnapshot.mockResolvedValue(
      flowCapture([...history.slice(4), "new output", "recovered output"]),
    );
    act(() => {
      second.push(controlEvent("other"));
      second.push(resizeEvent);
      second.push(dataEvent);
    });
    await flush();
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 32, animated: false });
    expect(channel.take).not.toHaveBeenCalled();
    expect(channel.resize).not.toHaveBeenCalled();
    expect(channel.input).not.toHaveBeenCalled();
    act(() => second.end());
    await flush();
  });

  it("projects flowing output at the phone width and reads logical lines without taking control", async () => {
    const text = "https://example.com/abcdef0123456789abcdef0123456789";
    const cells = text.split("").map((character) => ({
      text: character,
      columns: 1,
      style: 1,
      link: text,
    }));
    const frame = JSON.stringify({
      layout: "flow",
      cols: 40,
      rows: 8,
      fontPoints: 14,
      rowsInHistory: [
        { wrapped: true, cells: cells.slice(0, 40) },
        { wrapped: false, cells: cells.slice(40) },
        { wrapped: false, cells: [{ text: "界", columns: 2, style: 2 }] },
      ],
    });
    const pending = JSON.stringify({ layout: "pending", cols: 40, rows: 8 });
    readObserverSnapshot.mockResolvedValue(pending);
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() => renderer.render(<Harness environment={environment()} onAccessRequired={vi.fn()} />));
    await openTerminal(renderer);
    layoutTerminal(renderer);
    act(() => {
      stream.push(controlEvent("other"));
      stream.push({ kind: "resize", cols: 40, rows: 8 });
      stream.push(dataEvent);
    });
    await flush();
    act(() =>
      byTestID(renderer, "native-terminal").props.onResize({
        nativeEvent: { cols: 40, rows: 8, cellWidth: 8, cellHeight: 16, pixel: 1 },
      }),
    );
    await flush();

    expect(byTestID(renderer, "terminal-loading").props.accessibilityLabel).toBe(
      "Opening terminal...",
    );
    readObserverSnapshot.mockResolvedValue(frame);
    act(() => stream.push(dataEvent));
    await flush();

    const rows = renderer.container.queryAll(({ props }) => props.testID === "terminal-flow-row");
    expect(rows.map(textOf)).toEqual([text.slice(0, 20), text.slice(20, 40), text.slice(40), "界"]);
    const links = renderer.container.queryAll(({ props }) => props.accessibilityRole === "link");
    expect(links).toHaveLength(3);
    act(() => {
      for (const link of links) link.props.onPress();
    });
    expect(openURL.mock.calls).toEqual([[text], [text], [text]]);
    readObserverSnapshot.mockResolvedValue(pending);
    act(() => stream.push(dataEvent));
    await flush();
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-flow-row"),
    ).toHaveLength(4);

    act(() => toolsMenu(renderer).props.onReadScreen());
    await flush();
    expect(
      renderer.container.queryAll(({ props }) => props.selectable === true).map(textOf),
    ).toContain(`${text}\n界`);
    expect(channel.take).not.toHaveBeenCalled();
    expect(channel.input).not.toHaveBeenCalled();
    expect(channel.resize).not.toHaveBeenCalled();
    expect(mounts.count).toBe(1);
    readObserverSnapshot.mockResolvedValue(JSON.stringify({ layout: "grid", cols: 40, rows: 8 }));
    act(() => stream.push(dataEvent));
    await flush();
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-flow-row"),
    ).toHaveLength(0);
    act(() => stream.end());
    await flush();
  });

  it("previews and activates mail links while treating other schemes as text", async () => {
    const mail = "mailto:help@example.com?subject=Sigo";
    const arbitrary = "custom-app://open/something";
    readObserverSnapshot.mockResolvedValue(
      JSON.stringify({
        layout: "flow",
        cols: 20,
        rows: 8,
        rowsInHistory: [
          {
            wrapped: false,
            cells: [
              { text: "a", columns: 1, style: 4096 | 4 | (2 << 13), link: mail },
              { text: "b", columns: 1, style: 0, link: arbitrary },
            ],
          },
        ],
      }),
    );
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() => renderer.render(<Harness environment={environment()} onAccessRequired={vi.fn()} />));
    await openTerminal(renderer);
    layoutTerminal(renderer);
    act(() => {
      stream.push(controlEvent("other"));
      stream.push(resizeEvent);
      stream.push(dataEvent);
    });
    await flush();

    const links = renderer.container.queryAll(({ props }) => props.accessibilityRole === "link");
    expect(links.map(textOf)).toEqual(["a"]);
    act(() => links[0]?.props.onPress());
    expect(openURL).not.toHaveBeenCalled();
    const [title, target, buttons] = previewLink.mock.calls[0] ?? [];
    expect(title).toBe("Open mail link?");
    expect(target).toBe(mail);
    act(() => buttons?.[1]?.onPress?.());
    expect(openURL).toHaveBeenCalledExactlyOnceWith(mail);
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-flow-decoration"),
    ).toHaveLength(3);
    act(() => stream.end());
    await flush();
  });
});
