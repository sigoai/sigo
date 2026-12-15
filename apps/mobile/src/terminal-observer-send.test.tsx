import { act, createElement, Fragment, useImperativeHandle, type ReactNode, type Ref } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PageHeaderSlotProvider, type PageHeaderPatch } from "./page-header/page-header-slot.tsx";
import { publishInto } from "./page-header/testing.ts";
import { terminalFontSizeStore } from "./storage/preferences-storage.ts";
import { InputRejected, openTerminalChannel, TakeRefused } from "./terminal-channel.ts";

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

  it("同一终端重渲染（新的 link 对象）不重建观察流，也不清接管回执", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    act(() => renderer.render(<Harness environment={env} onAccessRequired={vi.fn()} />));
    await openTerminal(renderer);
    layoutTerminal(renderer);
    act(() => {
      stream.push(controlEvent());
      stream.push(resizeEvent);
      stream.push(dataEvent);
    });
    await flush();
    expect(vi.mocked(openTerminalChannel).mock.calls).toHaveLength(1);

    act(() =>
      renderer.render(
        <Harness environment={env} onAccessRequired={vi.fn()} initialDraft="typed" />,
      ),
    );
    await flush();

    expect(vi.mocked(openTerminalChannel).mock.calls).toHaveLength(1);
    expect(mounts.count).toBe(1);
    // Still writable: take-control receipt was not cleared, no re-take needed.
    expect(byTestID(renderer, "terminal-composer").props.sendLabel).toBe("Send");
  });

  it("按键触发的接管失败丢掉排队草稿，后续控制事件不会补发", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    channel.take.mockRejectedValue(new TakeRefused("conflict"));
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

    const composer = byTestID(renderer, "terminal-composer");
    act(() => (composer.props.onSend as () => void)());
    await flush();
    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(channel.input).not.toHaveBeenCalled();

    // The next control event should not re-take or send out the queued draft.
    act(() => stream.push(controlEvent("other")));
    await flush();
    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(channel.input).not.toHaveBeenCalled();
  });

  it("发送回复：没有输入权时先按窗格尺寸接管，输入带回执代次，换行按回车提交", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    channel.take.mockImplementation(async () => {
      const taken = controlEvent("self", 2);
      stream.push(taken);
      return taken;
    });
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <Harness
          environment={environment()}
          onAccessRequired={vi.fn()}
          initialDraft={"中文\n第二行"}
        />,
      ),
    );
    await openTerminal(renderer);
    layoutTerminal(renderer);
    act(() => {
      stream.push(controlEvent("other"));
      stream.push(resizeEvent);
      stream.push(dataEvent);
    });
    await flush();
    // Opening and viewing alone do not take control (mobile: only sending triggers implicit take control); mounted as visible.
    expect(channel.take).not.toHaveBeenCalled();
    expect(vi.mocked(openTerminalChannel).mock.calls[0]?.[2]).toBe(true);

    act(() => (byTestID(renderer, "terminal-composer").props.onSend as () => void)());
    await flush();
    await flush();
    expect(channel.take).toHaveBeenCalledExactlyOnceWith({ cols: 20, rows: 8 });
    expect(channel.input).toHaveBeenCalledExactlyOnceWith(2, [
      new TextEncoder().encode("中文\r第二行\r"),
    ]);
    expect(byTestID(renderer, "terminal-composer").props.value).toBe("");
    act(() => stream.end());
    await flush();
  });

  /**
   * Render with `draft`, let the terminal print `output` and the native view report `bracketedPaste`, then tap Send;
   * resolves once take control and input ran.
   */
  async function sendDraftAfter(output: string, draft: string, bracketedPaste = false) {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    channel.take.mockImplementation(async () => {
      const taken = controlEvent("self", 2);
      stream.push(taken);
      return taken;
    });
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <Harness environment={environment()} onAccessRequired={vi.fn()} initialDraft={draft} />,
      ),
    );
    await openTerminal(renderer);
    layoutTerminal(renderer);
    act(() => {
      stream.push(controlEvent("other"));
      stream.push(resizeEvent);
      stream.push({ kind: "data", data: new TextEncoder().encode(output) });
    });
    await flush();
    act(() => {
      byTestID(renderer, "native-terminal").props.onTerminalModes({
        nativeEvent: {
          alternateScreen: false,
          bracketedPaste,
          applicationCursorKeys: false,
          kittyKeyboardFlags: 0,
        },
      });
    });
    act(() => (byTestID(renderer, "terminal-composer").props.onSend as () => void)());
    await flush();
    await flush();
    return { renderer, stream };
  }

  it("sends a multi-line draft as one bracketed paste plus Enter once the program enabled bracketed paste", async () => {
    const { renderer, stream } = await sendDraftAfter(
      "\x1b[?2004h$ ",
      "explain this error\nthen fix it",
      true,
    );
    expect(channel.input).toHaveBeenCalledExactlyOnceWith(2, [
      new TextEncoder().encode("\x1b[200~explain this error\rthen fix it\x1b[201~\r"),
    ]);
    expect(byTestID(renderer, "terminal-composer").props.value).toBe("");
    act(() => stream.end());
    await flush();
  });

  it("sends a draft longer than one transport record as several records of one paste, without a length error", async () => {
    const line = "长".repeat(30_000);
    const { renderer, stream } = await sendDraftAfter("\x1b[?2004h", `${line}\n${line}`, true);
    expect(channel.input).toHaveBeenCalledTimes(1);
    const chunks = channel.input.mock.calls[0]?.[1] as readonly Uint8Array[];
    // 180014 bytes (6 + 90000 + 1 + 90000 + 6 + 1) need three 64 KiB records. The first ends one byte early: the
    // 65536th byte is inside a 3-byte character. The second boundary (byte 131071) falls between characters.
    expect(chunks.map((chunk) => chunk.byteLength)).toEqual([65_535, 65_536, 48_943]);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const text = chunks.map((chunk) => decoder.decode(chunk));
    expect(text.join("")).toBe(`\x1b[200~${line}\r${line}\x1b[201~\r`);
    expect(byTestID(renderer, "terminal-composer").props.value).toBe("");
    expect(renderer.container.queryAll((node) => textOf(node).includes("too long"))).toEqual([]);
    act(() => stream.end());
    await flush();
  });

  it("keeps the draft when the send is rejected", async () => {
    channel.input.mockRejectedValueOnce(new InputRejected("stale_epoch"));
    const { renderer, stream } = await sendDraftAfter("$ ", "a\nb");
    expect(channel.input).toHaveBeenCalledExactlyOnceWith(2, [new TextEncoder().encode("a\rb\r")]);
    expect(byTestID(renderer, "terminal-composer").props.value).toBe("a\nb");
    byTestID(renderer, "terminal-draft-rejected");
    act(() => stream.end());
    await flush();
  });

  it("configures the message box for literal text: no autocorrect, autocapitalize, spell check or smart punctuation", async () => {
    const { renderer, stream } = await sendDraftAfter("$ ", "");
    const composer = byTestID(renderer, "terminal-composer");
    expect(composer.props).toMatchObject({
      autoCorrect: false,
      autoCapitalize: "none",
      spellCheck: false,
      smartPunctuation: false,
    });
    act(() => stream.end());
    await flush();
  });

  it("终端页被盖住或回到前台时把可见性告诉数据通道", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    act(() => renderer.render(<Harness environment={env} onAccessRequired={vi.fn()} />));
    await openTerminal(renderer);
    act(() =>
      renderer.render(<Harness environment={env} onAccessRequired={vi.fn()} visible={false} />),
    );
    await flush();
    act(() => renderer.render(<Harness environment={env} onAccessRequired={vi.fn()} />));
    await flush();
    expect(channel.setVisible.mock.calls).toEqual([[false], [true]]);
    act(() => stream.end());
    await flush();
  });

  it("declares the phone native bar with More, keeps Back to Spaces out of More, and declares the same bar in the iPad detail column", async () => {
    vi.mocked(openTerminalChannel).mockImplementation(
      openWith(async function* () {
        yield* [];
        return undefined;
      }),
    );
    tools.open.mockClear();
    const published: (PageHeaderPatch | undefined)[] = [];
    const phone = createRoot({ textComponentTypes: ["Text"] });
    const render = (headerHidden: boolean) =>
      phone.render(
        <PageHeaderSlotProvider slots={publishInto(published)}>
          <Harness
            environment={environment()}
            onAccessRequired={vi.fn()}
            pageHeader={{ title: "demo", contentBehindBar: false, hidden: headerHidden }}
            headerHidden={headerHidden}
            onSpaces={vi.fn()}
          />
        </PageHeaderSlotProvider>,
      );
    act(() => render(false));
    const bar = published.at(-1);
    expect(bar).toMatchObject({ title: "demo", contentBehindBar: false });
    const more = bar?.right?.find((item) => item.accessibilityLabel === "More");
    expect(more).toMatchObject({ kind: "button", icon: "ellipsis-horizontal" });
    act(() => more?.kind === "button" && more.onPress());
    expect(tools.open).toHaveBeenCalledTimes(1);
    // Phone draws no in-content glass trigger; the native bar owns back, title, and More.
    expect(phone.container.queryAll((element) => element.type === "ToolsTrigger")).toHaveLength(0);
    expect("onSpaces" in toolsMenu(phone).props).toBe(false);

    // Landscape with the keyboard up: the bar hides and More stays reachable in the compact row.
    act(() => render(true));
    expect(published.at(-1)).toMatchObject({ hidden: true });
    expect(phone.container.queryAll((element) => element.type === "ToolsTrigger")).toHaveLength(1);
    act(() => phone.unmount());
    expect(published.at(-1)).toBeUndefined();

    // iPad detail column (SIGO-663): the same native bar with More, no in-content header.
    const tablet = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      tablet.render(
        <PageHeaderSlotProvider slots={publishInto(published)}>
          <Harness
            environment={environment()}
            onAccessRequired={vi.fn()}
            pageHeader={{ title: "demo", contentBehindBar: false, hideBackButton: true }}
            tablet
            onSpaces={vi.fn()}
          />
        </PageHeaderSlotProvider>,
      ),
    );
    expect(published.at(-1)).toMatchObject({ title: "demo", hideBackButton: true });
    expect(
      published.at(-1)?.right?.find((item) => item.accessibilityLabel === "More"),
    ).toBeDefined();
    expect(tablet.container.queryAll((element) => element.type === "ToolsTrigger")).toHaveLength(0);
    act(() => tablet.unmount());
  });
});
