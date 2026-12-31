import type { TerminalGrid } from "@sigo/terminals/contract";
import { act, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MobileEnvironmentProjectionState } from "./environment/environment-projection.ts";
import { terminalFontSizeStore } from "./storage/preferences-storage.ts";
import { openTerminalChannel, TakeRefused } from "./terminal-channel.ts";

const mounts = vi.hoisted(() => ({ count: 0 }));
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
const { readParserGrid, writeTerminal } = vi.hoisted(() => ({
  readParserGrid: vi.fn<() => Promise<TerminalGrid | null>>(),
  writeTerminal: vi.fn<() => Promise<string | undefined>>(),
}));

vi.mock("react-native-reanimated", async () => {
  const { createReanimatedMock } = await import("./test/reanimated.ts");
  return createReanimatedMock();
});

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("expo-image-picker", () => ({}));

vi.mock("react-native-gesture-handler", () => ({
  usePinchGesture: (gesture: unknown) => gesture,
  GestureDetector: "GestureDetector",
}));

vi.mock("react-native-quick-base64", () => ({
  toByteArray: (data: string) => Uint8Array.from(Buffer.from(data, "base64")),
  fromByteArray: (data: Uint8Array) => Buffer.from(data).toString("base64"),
}));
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
            parserGrid: readParserGrid,
            focusObservedInput: async () => true,
            blurObservedInput: async () => undefined,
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
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
  BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
  Keyboard: keyboard,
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
  TerminalOtherInput: "OtherInput",
}));
vi.mock("./terminal-link.ts", () => ({ terminalPlaceSubtitle: () => "place" }));
vi.mock("./ui/index.ts", async () => {
  const { createElement } = await import("react");
  const { DEFAULT_TERMINAL_MODES, decodeTerminalModes } =
    await import("./ui/patterns/terminal-key-bar/terminalModes.ts");
  const keys = await import("./ui/patterns/terminal-key-bar/terminalKeys.ts");
  return {
    ...keys,
    ...(await import("./test/terminal-parts.tsx")),
    Button: ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) =>
      createElement("Text", props, children),
    TerminalMessageBox: ({
      header,
      paste,
      ...props
    }: { header?: ReactNode; paste?: ReactNode } & Record<string, unknown>) =>
      createElement(
        "TerminalMessageBox",
        { testID: "terminal-message-box", ...props },
        header,
        paste,
      ),
    TerminalArrowPad: "TerminalArrowPad",
    DEFAULT_TERMINAL_MODES,
    decodeTerminalModes,
    Divider: "Divider",
    Spinner: "Spinner",
    Tag: ({ children }: { children?: ReactNode }) => createElement("Text", null, children),
    TerminalKeyBar: "TerminalKeyBar",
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
  makeEnvState,
  openTerminal,
  openWith,
  resizeEvent,
  TerminalStream,
  textOf,
} from "./test/terminal-observer-harness.tsx";

describe("TerminalObserver 断线保帧", () => {
  it("keeps the native parser and sends outage keys in order after a guarded resumed take", async () => {
    const first = new TerminalStream();
    const second = new TerminalStream();
    vi.mocked(openTerminalChannel)
      .mockImplementationOnce(openWith(() => first.events()))
      .mockImplementationOnce(openWith(() => second.events()));
    channel.take
      .mockRejectedValueOnce(new TakeRefused("conflict"))
      .mockResolvedValueOnce({ owner: "self", epoch: 4, viewers: [] });
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    const render = (reconnectToken: number) =>
      act(() =>
        renderer.render(
          <Harness
            environment={env}
            onAccessRequired={vi.fn()}
            reconnectToken={reconnectToken}
            messageBoxOpen={false}
          />,
        ),
      );
    try {
      render(0);
      await openTerminal(renderer);
      layoutTerminal(renderer);
      act(() => {
        first.push({ kind: "resume_started", id: "stream", offset: 0, snapshot: true });
        first.push(resizeEvent);
        first.push(controlEvent("none"));
        first.push(dataEvent);
      });
      await flush();
      expect(writeTerminal).toHaveBeenCalledWith(btoa("hello"));

      render(1);
      await flush();
      expect(vi.mocked(openTerminalChannel).mock.calls.at(-1)?.[5]).toEqual({
        id: "stream",
        offset: 5,
      });
      const terminal = byTestID(renderer, "native-terminal");
      expect(terminal.props.readOnly).toBe(false);
      act(() => {
        terminal.props.onInput({ nativeEvent: { data: btoa("a") } });
        terminal.props.onInput({ nativeEvent: { data: btoa("b") } });
      });
      expect(channel.input).not.toHaveBeenCalled();
      act(() => {
        second.push({ kind: "resume_started", id: "stream", offset: 5, snapshot: false });
        second.push(resizeEvent);
        second.push(controlEvent("none"));
        second.push({ kind: "data", data: new TextEncoder().encode(" world") });
      });
      await flush();
      expect(channel.take).toHaveBeenCalledWith({ cols: 20, rows: 8 }, true);
      expect(channel.input).toHaveBeenCalledWith(4, Uint8Array.of(97, 98));
      expect(writeTerminal).toHaveBeenCalledTimes(2);
      expect(writeTerminal).toHaveBeenNthCalledWith(1, btoa("hello"));
      expect(writeTerminal).toHaveBeenNthCalledWith(2, btoa(" world"));
    } finally {
      first.end();
      second.end();
      act(() => renderer.unmount());
    }
  });

  it.each([
    { theirs: undefined, name: "keeps the size it had" },
    { theirs: { cols: 90, rows: 30 }, name: "leaves the size that another viewer gave it" },
  ])(
    "a terminal this device held asks for control back after a reconnect and $name",
    async ({ theirs }) => {
      const first = new TerminalStream();
      const second = new TerminalStream();
      vi.mocked(openTerminalChannel)
        .mockImplementationOnce(openWith(() => first.events()))
        .mockImplementationOnce(openWith(() => second.events()));
      const phone = { cols: 20, rows: 8 };
      channel.take.mockImplementationOnce(async () => {
        const taken = { ...controlEvent("self", 2), grid: phone };
        first.push(taken);
        return taken;
      });
      channel.take.mockImplementationOnce(async () => {
        const taken = { ...controlEvent("self", 3), grid: theirs ?? phone };
        // The receipt answers the take before the stream yields its control state.
        setTimeout(() => second.push(taken), 0);
        return taken;
      });
      const renderer = createRoot({ textComponentTypes: ["Text"] });
      const env = environment();
      const render = (reconnectToken: number) =>
        act(() =>
          renderer.render(
            <Harness
              environment={env}
              onAccessRequired={vi.fn()}
              reconnectToken={reconnectToken}
              messageBoxOpen={false}
            />,
          ),
        );
      render(0);
      await openTerminal(renderer);
      layoutTerminal(renderer);
      act(() => {
        first.push({ kind: "resume_started", id: "stream", offset: 0, snapshot: true });
        first.push(resizeEvent);
        first.push(controlEvent("none"));
        first.push(dataEvent);
      });
      await flush();
      expect(channel.take).toHaveBeenCalledExactlyOnceWith(phone);

      render(1);
      await flush();
      act(() => {
        second.push({ kind: "resume_started", id: "stream", offset: 5, snapshot: false });
        second.push(resizeEvent);
        second.push(controlEvent("none", 2));
      });
      // Past the 150 ms resize debounce.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
      });
      expect(channel.take).toHaveBeenCalledTimes(2);
      expect(channel.take).toHaveBeenLastCalledWith(phone, true);
      expect(channel.resize).not.toHaveBeenCalled();
      expect(channel.input).not.toHaveBeenCalled();

      // The next key is attention: it puts this device's size back first.
      act(() =>
        byTestID(renderer, "native-terminal").props.onInput({ nativeEvent: { data: btoa("a") } }),
      );
      await flush();
      expect(channel.resize).toHaveBeenCalledTimes(theirs ? 1 : 0);
      expect(channel.input).toHaveBeenCalledExactlyOnceWith(3, Uint8Array.of(97));
      act(() => renderer.unmount());
    },
  );

  it("corrects a stated grid once slow receipts of the resumed keys arrive", async () => {
    const first = new TerminalStream();
    const second = new TerminalStream();
    vi.mocked(openTerminalChannel)
      .mockImplementationOnce(openWith(() => first.events()))
      .mockImplementationOnce(openWith(() => second.events()));
    const taken = {
      ...controlEvent("self", 4),
      grid: { cols: 90, rows: 30 },
    };
    channel.take.mockRejectedValueOnce(new TakeRefused("conflict"));
    channel.take.mockImplementationOnce(async () => {
      second.push(taken);
      return taken;
    });
    let receipt!: () => void;
    channel.input.mockImplementationOnce(() => new Promise((resolve) => (receipt = resolve)));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    const render = (reconnectToken: number) =>
      act(() =>
        renderer.render(
          <Harness
            environment={env}
            onAccessRequired={vi.fn()}
            reconnectToken={reconnectToken}
            messageBoxOpen={false}
          />,
        ),
      );
    try {
      render(0);
      await openTerminal(renderer);
      layoutTerminal(renderer);
      act(() => {
        first.push({ kind: "resume_started", id: "stream", offset: 0, snapshot: true });
        first.push(resizeEvent);
        first.push(controlEvent("none"));
        first.push(dataEvent);
      });
      await flush();
      render(1);
      await flush();
      act(() =>
        byTestID(renderer, "native-terminal").props.onInput({ nativeEvent: { data: btoa("a") } }),
      );
      act(() => {
        second.push({ kind: "resume_started", id: "stream", offset: 5, snapshot: false });
        second.push(resizeEvent);
        second.push(controlEvent("none"));
        second.push(dataEvent);
      });
      await flush();
      expect(channel.input).toHaveBeenCalledTimes(1);
      expect(channel.resize).not.toHaveBeenCalled();
      receipt();
      await flush();
      expect(channel.resize).toHaveBeenCalledTimes(1);
      expect(channel.resize).toHaveBeenCalledWith(
        4,
        expect.objectContaining({ cols: 20, rows: 8 }),
      );
    } finally {
      first.end();
      second.end();
      act(() => renderer.unmount());
    }
  });

  it("flushes buffered outage keys after a full-restart snapshot when guarded take succeeds", async () => {
    const first = new TerminalStream();
    const second = new TerminalStream();
    vi.mocked(openTerminalChannel)
      .mockImplementationOnce(openWith(() => first.events()))
      .mockImplementationOnce(openWith(() => second.events()));
    channel.take
      .mockRejectedValueOnce(new TakeRefused("conflict"))
      .mockResolvedValueOnce({ owner: "self", epoch: 5, viewers: [] });
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    const render = (reconnectToken: number) =>
      act(() =>
        renderer.render(
          <Harness
            environment={env}
            onAccessRequired={vi.fn()}
            reconnectToken={reconnectToken}
            messageBoxOpen={false}
          />,
        ),
      );
    try {
      render(0);
      await openTerminal(renderer);
      layoutTerminal(renderer);
      act(() => {
        first.push({ kind: "resume_started", id: "d1:s1:41:7", offset: 0, snapshot: true });
        first.push(resizeEvent);
        first.push(controlEvent("none"));
        first.push(dataEvent);
      });
      await flush();

      render(1);
      await flush();
      const terminal = byTestID(renderer, "native-terminal");
      act(() => {
        terminal.props.onInput({ nativeEvent: { data: btoa("x") } });
        terminal.props.onInput({ nativeEvent: { data: btoa("y") } });
      });
      expect(channel.input).not.toHaveBeenCalled();

      act(() => {
        second.push({ kind: "resume_started", id: "d2:s2:41:7", offset: 0, snapshot: true });
        second.push(resizeEvent);
        second.push(controlEvent("none"));
        second.push(dataEvent);
      });
      await flush();
      expect(channel.take).toHaveBeenCalledWith({ cols: 20, rows: 8 }, true);
      expect(channel.input).toHaveBeenCalledWith(5, Uint8Array.of(120, 121));
      expect(writeTerminal).toHaveBeenLastCalledWith(btoa("\x1bchello"));
    } finally {
      first.end();
      second.end();
      act(() => renderer.unmount());
    }
  });

  it("keeps the last frame quiet for three seconds, then shows one reconnect status and a delayed Retry", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    const render = (state: MobileEnvironmentProjectionState) =>
      act(() =>
        renderer.render(
          <Harness environment={env} environmentState={state} onAccessRequired={vi.fn()} />,
        ),
      );
    const lost = makeEnvState({ transport: "relay_disconnected" });
    const healthy = makeEnvState();
    render(healthy);
    await openTerminal(renderer);
    layoutTerminal(renderer);
    act(() => {
      stream.push(controlEvent("other"));
      stream.push(resizeEvent);
      stream.push(dataEvent);
    });
    await flush();

    vi.useFakeTimers();
    try {
      const notices = () =>
        renderer.container.queryAll(({ props }) => props.testID === "terminal-connection-banner");
      render(lost);
      act(() => vi.advanceTimersByTime(2_999));
      expect(notices()).toHaveLength(0);
      render(healthy);
      act(() => vi.advanceTimersByTime(1));
      expect(notices()).toHaveLength(0);

      render(lost);
      act(() => vi.advanceTimersByTime(3_000));
      expect(notices()).toHaveLength(1);
      expect(textOf(notices()[0]!)).toContain("Connecting to the computer…");
      expect(byTestID(renderer, "terminal-frame-scrim").props.style).toContainEqual({
        opacity: 0.5,
      });
      expect(byTestID(renderer, "native-terminal").props.readOnly).toBe(true);
      expect(mounts.count).toBe(1);
      act(() => vi.advanceTimersByTime(26_999));
      expect(textOf(notices()[0]!)).toContain("Connecting to the computer…");
      act(() => vi.advanceTimersByTime(1));
      expect(textOf(notices()[0]!)).toContain("Could not reconnect");
      expect(textOf(byTestID(renderer, "terminal-connection-banner-button"))).toBe("Retry");
      expect(mounts.count).toBe(1);
    } finally {
      act(() => renderer.unmount());
      vi.useRealTimers();
    }
  });

  beforeEach(() => {
    mounts.count = 0;
    terminalFontSizeStore.clear();
    readParserGrid.mockReset().mockResolvedValue(null);
    writeTerminal.mockReset().mockResolvedValue(undefined);
    for (const fn of Object.values(channel)) fn.mockClear();
    channel.take.mockReset();
    vi.mocked(openTerminalChannel).mockReset();
  });

  it.each([true, false])(
    "ignores a late native write from a stream with snapshot=%s",
    async (snapshot) => {
      const first = new TerminalStream();
      const second = new TerminalStream();
      const pending = Promise.withResolvers<undefined>();
      writeTerminal.mockReturnValueOnce(pending.promise);
      vi.mocked(openTerminalChannel)
        .mockImplementationOnce(openWith(() => first.events()))
        .mockImplementationOnce(openWith(() => second.events()))
        .mockImplementationOnce(openWith(() => second.events()));
      const renderer = createRoot({ textComponentTypes: ["Text"] });
      const env = environment();
      const render = (reconnectToken: number) =>
        act(() =>
          renderer.render(
            <Harness
              environment={env}
              onAccessRequired={vi.fn()}
              reconnectToken={reconnectToken}
            />,
          ),
        );
      try {
        render(0);
        await openTerminal(renderer);
        first.push({ kind: "resume_started", id: "old", offset: 0, snapshot });
        first.push(resizeEvent);
        first.push(dataEvent);
        await flush();
        expect(writeTerminal).toHaveBeenCalledOnce();

        render(1);
        await flush();
        expect(vi.mocked(openTerminalChannel).mock.calls.at(-1)?.[5]).toBeUndefined();
        second.push({ kind: "resume_started", id: "new", offset: 0, snapshot: true });
        second.push(resizeEvent);
        second.push(dataEvent);
        await flush();
        expect(writeTerminal).toHaveBeenCalledTimes(2);
        pending.resolve(undefined);
        await flush();

        render(2);
        await flush();
        expect(vi.mocked(openTerminalChannel).mock.calls.at(-1)?.[5]).toEqual({
          id: "new",
          offset: 5,
        });
      } finally {
        pending.resolve(undefined);
        first.end();
        second.end();
        act(() => renderer.unmount());
      }
    },
  );

  it("mounts with the grid that the laid out frame fits, and not before", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() => renderer.render(<Harness environment={environment()} onAccessRequired={vi.fn()} />));
    act(() =>
      byTestID(renderer, "native-terminal").props.onResize({
        nativeEvent: { cols: 20, rows: 8, cellWidth: 8, cellHeight: 16, pixel: 1 },
      }),
    );
    await flush();
    expect(openTerminalChannel).not.toHaveBeenCalled();

    layoutTerminal(renderer, 416, 480);
    await flush();
    expect(vi.mocked(openTerminalChannel).mock.calls[0]?.[2]).toEqual({ cols: 52, rows: 30 });
  });

  it("drops parser replies and only sends deliberate composer input", async () => {
    const reply = new TextEncoder().encode("\u001b[1;1R");
    const encodedReply = Buffer.from(reply).toString("base64");
    writeTerminal.mockResolvedValue(encodedReply);
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    channel.take.mockImplementation(async () => {
      const taken = controlEvent("self", 2);
      stream.push(taken);
      return taken;
    });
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
    expect(byTestID(renderer, "native-terminal").props.allowTerminalReplies).toBe(false);
    expect(writeTerminal).toHaveBeenCalledWith(btoa("hello"));
    // Opening takes control and sends nothing.
    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(channel.input).not.toHaveBeenCalled();

    act(() => (byTestID(renderer, "terminal-message-box").props.onSend as () => void)());
    await flush();
    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(channel.input).toHaveBeenCalledExactlyOnceWith(2, [
      new TextEncoder().encode("kept draft\r"),
    ]);

    act(() => stream.push(dataEvent));
    await flush();
    expect(byTestID(renderer, "native-terminal").props.allowTerminalReplies).toBe(false);
    expect(channel.input).toHaveBeenCalledTimes(1);

    act(() => {
      stream.push(controlEvent("other", 3));
      stream.push(dataEvent);
    });
    await flush();
    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(channel.input).toHaveBeenCalledTimes(1);
    expect(channel.resize).not.toHaveBeenCalled();
    act(() => stream.end());
    await flush();
  });

  it("waits for the native parser grid before writing the first replay", async () => {
    const stream = new TerminalStream();
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const source = { cols: 100, rows: 24 };
    let parserGrid = { cols: 20, rows: 5 };
    let parsedAt: typeof parserGrid | undefined;
    readParserGrid.mockImplementation(async () => parserGrid);
    writeTerminal.mockImplementation(async () => {
      parsedAt = parserGrid;
      return undefined;
    });
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));

    act(() => renderer.render(<Harness environment={environment()} onAccessRequired={vi.fn()} />));
    await openTerminal(renderer);
    layoutTerminal(renderer);
    act(() => {
      stream.push(controlEvent("other"));
      stream.push({ kind: "resize", ...source });
      stream.push(dataEvent);
    });
    await flush();
    act(() =>
      byTestID(renderer, "native-terminal").props.onResize({
        nativeEvent: { ...source, cellWidth: 8, cellHeight: 16, pixel: 1 },
      }),
    );
    await flush();
    expect(parsedAt).toBeUndefined();

    parserGrid = source;
    await act(async () => {
      await vi.waitFor(() => expect(parsedAt).toEqual({ cols: 100, rows: 24 }));
    });
    expect(channel.resize).not.toHaveBeenCalled();
    act(() => stream.end());
    await flush();
  });

  it("waits for the native parser grid before writing the reconnect replay", async () => {
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    const onAccessRequired = vi.fn();
    const first = new TerminalStream();
    const second = new TerminalStream();
    let current = first;
    const source = { cols: 100, rows: 24 };
    let parserGrid = { cols: 20, rows: 8 };
    readParserGrid.mockImplementation(async () => parserGrid);
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => current.events()));
    const render = (reconnectToken: number) =>
      act(() =>
        renderer.render(
          <Harness
            environment={env}
            onAccessRequired={onAccessRequired}
            reconnectToken={reconnectToken}
          />,
        ),
      );
    render(0);
    await openTerminal(renderer);
    act(() => {
      first.push(resizeEvent);
      first.push(dataEvent);
      first.end();
    });
    await flush();
    expect(writeTerminal).toHaveBeenCalledExactlyOnceWith(btoa("hello"));
    writeTerminal.mockClear();

    current = second;
    parserGrid = { cols: 20, rows: 5 };
    render(1);
    act(() => {
      second.push({ kind: "resize", ...source });
      second.push(dataEvent);
    });
    await flush();
    act(() =>
      byTestID(renderer, "native-terminal").props.onResize({
        nativeEvent: { ...source, cellWidth: 8, cellHeight: 16, pixel: 1 },
      }),
    );
    await flush();
    expect(writeTerminal).not.toHaveBeenCalled();

    parserGrid = source;
    await act(async () => {
      await vi.waitFor(() =>
        expect(writeTerminal).toHaveBeenCalledExactlyOnceWith(btoa("\x1bchello")),
      );
    });
    expect(byTestID(renderer, "terminal-message-box").props.sendLabel).toBe("Send");
    expect(mounts.count).toBe(1);
    act(() => second.end());
    await flush();
  });
});
