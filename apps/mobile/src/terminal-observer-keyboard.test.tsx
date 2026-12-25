import { act, createElement, Fragment, useImperativeHandle, type ReactNode, type Ref } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { terminalFontSizeStore } from "./storage/preferences-storage.ts";
import { openTerminalChannel } from "./terminal-channel.ts";
import { terminalDraftTargetFromLink } from "./terminal-drafts.ts";
import { terminalMessageBoxes } from "./terminal-message-box-state.ts";
import type { TerminalModes } from "./ui/patterns/terminal-key-bar/terminalModes.ts";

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
            readObserverSnapshot,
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
  const keys = await import("./ui/patterns/terminal-key-bar/terminalKeys.ts");
  return {
    ...keys,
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
    StatePanel: "StatePanel",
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
  harnessLink,
  layoutTerminal,
  openTerminal,
  openWith,
  resizeEvent,
  TerminalStream,
} from "./test/terminal-observer-harness.tsx";

describe("PTY size while the system keyboard is up (decision 0129 section 6)", () => {
  // Cells are 8x16 pt; the resting layout 160x128 fits 20x8, as the PTY reports.
  const vim: TerminalModes = {
    alternateScreen: true,
    bracketedPaste: true,
    applicationCursorKeys: true,
    kittyKeyboardFlags: 0,
  };

  beforeEach(() => {
    terminalFontSizeStore.clear();
    readObserverSnapshot.mockReset().mockResolvedValue(null);
    writeTerminal.mockReset().mockResolvedValue(undefined);
    for (const fn of Object.values(channel)) fn.mockClear();
    channel.take.mockReset();
    vi.mocked(openTerminalChannel).mockReset();
  });

  /** Past the 150 ms resize debounce. */
  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
  }

  async function control() {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() => renderer.render(<Harness environment={environment()} onAccessRequired={vi.fn()} />));
    await openTerminal(renderer);
    layoutTerminal(renderer);
    channel.take.mockImplementation(async () => {
      const taken = { ...controlEvent("self", 3), grid: { cols: 20, rows: 8 } };
      stream.push(taken);
      return taken;
    });
    act(() => {
      stream.push(controlEvent("other"));
      stream.push(resizeEvent);
      stream.push(dataEvent);
    });
    await flush();
    // Sending takes control at the resting size.
    act(() => (byTestID(renderer, "terminal-message-box").props.onSend as () => void)());
    await flush();
    expect(channel.take).toHaveBeenCalledExactlyOnceWith({ cols: 20, rows: 8 });
    await settle();
    expect(channel.resize).not.toHaveBeenCalled();
    const keyboardUp = (up: boolean, width = 160, height = 64) => {
      // KeyboardAvoidingView lays the page out again on the same keyboard event.
      act(() => keyboard.emit(up ? "keyboardWillShow" : "keyboardWillHide"));
      layoutTerminal(renderer, width, height);
      act(() => keyboard.emit(up ? "keyboardDidShow" : "keyboardDidHide"));
    };
    const modes = (nativeEvent: TerminalModes) => {
      act(() => {
        byTestID(renderer, "native-terminal").props.onTerminalModes({ nativeEvent });
      });
    };
    /** The box holding the native terminal inside the vertical scroll view. */
    const canvas = () => {
      const [box] = renderer.container.queryAll(
        (node) =>
          node.type === "View" &&
          node.children.some(
            (child) => typeof child !== "string" && child.props.testID === "native-terminal",
          ),
      );
      return box?.props.style as { height: number; marginTop?: number };
    };
    const stop = async () => {
      act(() => keyboard.emit("keyboardDidHide"));
      act(() => stream.end());
      await flush();
      act(() => renderer.unmount());
    };
    return { renderer, stream, keyboardUp, modes, canvas, stop };
  }

  it("puts the PTY back when another viewer's attach moved it", async () => {
    const { stream, stop } = await control();
    act(() => stream.push({ ...controlEvent("self", 3), grid: { cols: 200, rows: 120 } }));
    await settle();
    expect(channel.resize).toHaveBeenCalledExactlyOnceWith(3, {
      kind: "resize",
      cols: 20,
      rows: 8,
    });
    act(() => stream.push({ ...controlEvent("self", 3), grid: { cols: 20, rows: 8 } }));
    await settle();
    expect(channel.resize).toHaveBeenCalledTimes(1);
    await stop();
  });

  it("reclaims its size with the next key after a viewer that is not a mount moved the PTY", async () => {
    const { renderer, stream, stop } = await control();
    channel.input.mockClear();
    const theirs = { cols: 100, rows: 30 };
    act(() => stream.push({ kind: "resize", ...theirs }));
    act(() => stream.push({ kind: "moved", ...theirs }));
    await flush();
    act(() =>
      byTestID(renderer, "native-terminal").props.onResize({
        nativeEvent: { ...theirs, cellWidth: 8, cellHeight: 16, pixel: 1 },
      }),
    );
    // Neither the move nor a new layout is attention (ADR-0016).
    layoutTerminal(renderer, 256, 80);
    await settle();
    expect(channel.resize).not.toHaveBeenCalled();

    act(() => terminalMessageBoxes.setOpen(terminalDraftTargetFromLink(harnessLink()), true));
    act(() => (byTestID(renderer, "terminal-message-box").props.onSend as () => void)());
    await flush();
    expect(channel.resize).toHaveBeenCalledExactlyOnceWith(3, { cols: 32, rows: 5 });
    expect(channel.input).toHaveBeenCalledTimes(1);
    expect(channel.resize.mock.invocationCallOrder[0]).toBeLessThan(
      channel.input.mock.invocationCallOrder[0]!,
    );
    act(() => stream.push({ kind: "resize", cols: 32, rows: 5 }));
    await settle();
    expect(channel.resize).toHaveBeenCalledTimes(1);
    await stop();
  });

  it("keeps the PTY size in the normal screen and keeps its last text above the keyboard", async () => {
    const { renderer, keyboardUp, canvas, stop } = await control();

    keyboardUp(true);
    await settle();
    expect(channel.resize).not.toHaveBeenCalled();
    // The last row ends at the bottom of the 64 pt frame above the input rows.
    const { height, marginTop = 0 } = canvas();
    expect(height + marginTop).toBe(64);

    // Rows of 16 pt: a new shell with one line of text stays in view at the top, and rises with its text.
    const contentRows = (rows: number) => {
      act(() => {
        byTestID(renderer, "native-terminal").props.onContentRows({ nativeEvent: { rows } });
      });
    };
    contentRows(1);
    expect(canvas().marginTop ?? 0).toBeCloseTo(0);
    contentRows(5);
    expect(canvas().marginTop).toBe(-16);
    contentRows(20);
    expect(height + (canvas().marginTop ?? 0)).toBe(64);

    keyboardUp(false, 160, 128);
    await settle();
    expect(channel.resize).not.toHaveBeenCalled();
    expect(canvas().marginTop ?? 0).toBe(0);
    await stop();
  });

  it("fits the PTY to the space above the input rows in a full-screen program", async () => {
    const { keyboardUp, modes, stop } = await control();
    modes(vim);

    keyboardUp(true);
    await settle();
    expect(channel.resize).toHaveBeenCalledExactlyOnceWith(3, {
      kind: "resize",
      cols: 20,
      rows: 4,
    });

    keyboardUp(false, 160, 128);
    await settle();
    expect(channel.resize).toHaveBeenLastCalledWith(3, { kind: "resize", cols: 20, rows: 8 });
    await stop();
  });

  it("still resizes on rotation, with the keyboard down or up", async () => {
    const { renderer, keyboardUp, stop } = await control();

    layoutTerminal(renderer, 256, 80);
    await settle();
    expect(channel.resize).toHaveBeenLastCalledWith(3, { kind: "resize", cols: 32, rows: 5 });

    keyboardUp(true, 256, 48);
    await settle();
    expect(channel.resize).toHaveBeenCalledTimes(1);

    // Rotating back with the keyboard up: no resting size for this width is known yet, so fit what is visible.
    layoutTerminal(renderer, 160, 64);
    await settle();
    expect(channel.resize).toHaveBeenLastCalledWith(3, { kind: "resize", cols: 20, rows: 4 });
    await stop();
  });
});
