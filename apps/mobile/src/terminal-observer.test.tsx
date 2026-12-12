import type { EnvironmentProjectionState, LocalCoreStatus } from "@sigo/environment/contract";
import { terminalImageNotice } from "@sigo/terminals/client";
import {
  act,
  createElement,
  Fragment,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { createRoot as createTestRoot, type Root, type TestInstance } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EnvironmentError } from "./environment-api.ts";
import type { EnvironmentConnection } from "./environment/connection.ts";
import type { MobileEnvironmentProjectionState } from "./environment/environment-projection.ts";
import { AccessRefused, type AccessRefusal } from "./environment/join.ts";
import { PageHeaderSlotProvider, type PageHeaderPatch } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { publishInto } from "./page-header/testing.ts";
import { terminalFontSizeStore } from "./storage/preferences-storage.ts";
import {
  InputRejected,
  openTerminalChannel,
  TakeRefused,
  type ChannelControl,
  type ChannelEvent,
  type TerminalChannel,
} from "./terminal-channel.ts";
import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import { terminalDrafts, terminalDraftTargetFromLink } from "./terminal-drafts.ts";
import { terminalHistory } from "./terminal-history.ts";
import { terminalInputWays } from "./terminal-input-way.ts";
import { TerminalObserver } from "./terminal-observer.tsx";
import type { TerminalModes } from "./ui/patterns/terminal-key-bar/terminalModes.ts";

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

/**
 * Roots a test left mounted keep observing (and auto-reconnecting) after it ends, and can take the next test's
 * stream events; unmount every root after each test.
 */
const mountedRoots = new Set<Root>();
function createRoot(...args: Parameters<typeof createTestRoot>): Root {
  const root = createTestRoot(...args);
  mountedRoots.add(root);
  return root;
}
afterEach(() => {
  for (const root of mountedRoots) {
    try {
      act(() => root.unmount());
    } catch {
      // Already unmounted by the test.
    }
  }
  mountedRoots.clear();
});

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

type ObserveEvent = ChannelEvent;

function controlEvent(
  owner: "none" | "self" | "other" = "self",
  epoch = 1,
): Extract<ObserveEvent, { kind: "control" }> {
  return {
    kind: "control",
    owner,
    epoch,
    viewers: [],
    ...(owner === "other" && { holder: { kind: "computer" as const } }),
  };
}
const resizeEvent: ObserveEvent = { kind: "resize", cols: 20, rows: 8 };
const dataEvent: ObserveEvent = { kind: "data", data: new TextEncoder().encode("hello") };

/** Mock for the terminal screen data channel: events come from `events`; take, input, resize, and image are recorded on vi.fn. */
const channel = {
  take: vi.fn<TerminalChannel["take"]>(),
  input: vi.fn<TerminalChannel["input"]>(async () => undefined),
  resize: vi.fn<TerminalChannel["resize"]>(async () => undefined),
  setVisible: vi.fn<TerminalChannel["setVisible"]>(),
  pasteImage: vi.fn<TerminalChannel["pasteImage"]>(),
  close: vi.fn<TerminalChannel["close"]>(),
};

/** Provide these events for the next (or every) terminal open. */
function openWith(events: () => AsyncGenerator<ObserveEvent, undefined>) {
  return async (): Promise<TerminalChannel> => ({ ...channel, events: events() });
}

class TerminalStream {
  #queue: ObserveEvent[] = [];
  #ended = false;
  #wake: (() => void) | undefined;

  push(event: ObserveEvent) {
    this.#queue.push(event);
    this.#wake?.();
  }

  end() {
    this.#ended = true;
    this.#wake?.();
  }

  async *events(): AsyncGenerator<ObserveEvent, undefined> {
    for (;;) {
      const next = this.#queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (this.#ended) return;
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
      this.#wake = undefined;
    }
  }
}

function byTestID(renderer: Root, testID: string): TestInstance {
  const matches = renderer.container.queryAll((element) => element.props.testID === testID);
  expect(matches).toHaveLength(1);
  return matches[0] as TestInstance;
}

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

interface HarnessProps {
  environment: EnvironmentConnection;
  environmentState?: MobileEnvironmentProjectionState;
  active?: boolean;
  coreId?: string;
  onAccessRequired: (reason?: AccessRefusal) => void;
  reconnectToken?: number;
  initialDraft?: string;
  initialUnconfirmed?: boolean;
  tablet?: boolean;
  visible?: boolean;
  keyboardInput?: boolean;
  pageHeader?: PageHeader;
  headerHidden?: boolean;
  onSpaces?: () => void;
  onTerminalModes?: (modes: TerminalModes) => void;
}

function Harness({
  environment,
  environmentState,
  active = true,
  coreId = "core",
  onAccessRequired,
  reconnectToken = 0,
  initialDraft = "kept draft",
  initialUnconfirmed = false,
  tablet = false,
  visible = true,
  keyboardInput = false,
  pageHeader,
  headerHidden = false,
  onSpaces,
  onTerminalModes,
}: HarnessProps) {
  const [draft, setDraft] = useState(initialDraft);
  const [replyUnconfirmed, setReplyUnconfirmed] = useState(initialUnconfirmed);
  const latestPaste = useRef<TerminalClipboardOperation | undefined>(undefined);
  const [pasteNotice, setPasteNotice] = useState("");
  return (
    <TerminalObserver
      clipboardFeedback={{
        pasteNotice,
        setPasteNotice,
        isCurrentPaste: (paste) => latestPaste.current === paste,
        rememberPaste: (paste) => {
          latestPaste.current = paste;
        },
      }}
      link={{
        service: new URL("https://example.test"),
        environmentId: "env",
        reference: { environmentId: "env", coreId, address: "t1" },
        href: `sigo://remote?environment=env&core=${coreId}&terminal=t1`,
      }}
      environment={environment}
      environmentState={environmentState}
      active={active}
      draft={draft}
      setDraft={setDraft}
      replyUnconfirmed={replyUnconfirmed}
      setReplyUnconfirmed={setReplyUnconfirmed}
      onAccessRequired={onAccessRequired}
      onRetry={() => undefined}
      reconnectToken={reconnectToken}
      tablet={tablet}
      visible={visible}
      keyboardInput={keyboardInput}
      headerHidden={headerHidden}
      {...(pageHeader && { pageHeader })}
      {...(onSpaces && { onSpaces })}
      {...(onTerminalModes && { onTerminalModes })}
    />
  );
}

function environment() {
  const post = vi.fn() as unknown as EnvironmentConnection["post"];
  return {
    id: "env",
    post,
    lease: () => ({ session: null, post }),
    device: vi.fn() as unknown as EnvironmentConnection["device"],
    join: vi.fn().mockResolvedValue(undefined),
  };
}

async function openTerminal(renderer: Root) {
  const native = byTestID(renderer, "native-terminal");
  act(() =>
    native.props.onResize({
      nativeEvent: { cols: 20, rows: 8, cellWidth: 8, cellHeight: 16, pixel: 1 },
    }),
  );
  await flush();
}

/** Give the terminal canvas a visible size to compute preferredGrid; required for implicit take control and sending. */
function layoutTerminal(renderer: Root, width = 160, height = 128) {
  const scroll = renderer.container.queryAll(
    (element) => element.type === "ScrollView" && typeof element.props.onLayout === "function",
  )[0];
  act(() =>
    scroll?.props.onLayout?.({
      nativeEvent: { layout: { x: 0, y: 0, width, height } },
    }),
  );
}

function toolsMenu(renderer: Root): TestInstance {
  const matches = renderer.container.queryAll((element) => element.type === "ToolsMenu");
  expect(matches).toHaveLength(1);
  return matches[0] as TestInstance;
}

const flowCapture = (lines: string[], grid = { cols: 20, rows: 8 }) =>
  JSON.stringify({
    layout: "flow",
    ...grid,
    rowsInHistory: lines.map((line) => ({
      wrapped: false,
      cells: Array.from(line, (text) => ({ text, columns: text === "界" ? 2 : 1, style: 0 })),
    })),
  });

describe("TerminalObserver 断线保帧", () => {
  it("keeps the native parser and sends outage keys in order after a guarded resumed take", async () => {
    const first = new TerminalStream();
    const second = new TerminalStream();
    vi.mocked(openTerminalChannel)
      .mockImplementationOnce(openWith(() => first.events()))
      .mockImplementationOnce(openWith(() => second.events()));
    channel.take.mockResolvedValueOnce({ owner: "self", epoch: 4, viewers: [] });
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    const render = (reconnectToken: number) =>
      act(() =>
        renderer.render(
          <Harness
            environment={env}
            onAccessRequired={vi.fn()}
            reconnectToken={reconnectToken}
            keyboardInput
          />,
        ),
      );
    try {
      render(0);
      await openTerminal(renderer);
      layoutTerminal(renderer);
      act(() => {
        first.push({ kind: "resume_started", id: "stream", offset: 0, snapshot: true });
        first.push(controlEvent("none"));
        first.push(resizeEvent);
        first.push(dataEvent);
      });
      await flush();
      expect(writeTerminal).toHaveBeenCalledWith(btoa("hello"));

      render(1);
      await flush();
      expect(vi.mocked(openTerminalChannel).mock.calls.at(-1)?.[4]).toEqual({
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
        second.push(controlEvent("none"));
        second.push(resizeEvent);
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
      expect(textOf(notices()[0]!)).toBe("Reconnecting…");
      expect(byTestID(renderer, "terminal-frame-scrim").props.style).toContainEqual({
        opacity: 0.25,
      });
      expect(byTestID(renderer, "native-terminal").props.readOnly).toBe(true);
      expect(mounts.count).toBe(1);
      act(() => vi.advanceTimersByTime(26_999));
      expect(textOf(notices()[0]!)).toBe("Reconnecting…");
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
    readObserverSnapshot.mockReset().mockResolvedValue(null);
    openURL.mockClear();
    previewLink.mockClear();
    scrollToOffset.mockClear();
    writeTerminal.mockReset().mockResolvedValue(undefined);
    for (const fn of Object.values(channel)) fn.mockClear();
    channel.take.mockReset();
    vi.mocked(openTerminalChannel).mockReset();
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
    expect(channel.take).not.toHaveBeenCalled();
    expect(channel.input).not.toHaveBeenCalled();

    act(() => (byTestID(renderer, "terminal-composer").props.onSend as () => void)());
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
    readObserverSnapshot.mockImplementation(async () =>
      flowCapture(parsedAt ? ["late attach history"] : [], parserGrid),
    );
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
    expect(textOf(byTestID(renderer, "terminal-flow-row"))).toBe("late attach history");
    expect(channel.take).not.toHaveBeenCalled();
    expect(channel.resize).not.toHaveBeenCalled();
    act(() => stream.end());
    await flush();
  });

  it("writes the reconnect replay on a matching grid-only capture", async () => {
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    const onAccessRequired = vi.fn();
    const first = new TerminalStream();
    const second = new TerminalStream();
    let current = first;
    const source = { cols: 100, rows: 24 };
    let parserGrid = { cols: 20, rows: 8 };
    let layout: "grid" | "pending" = "grid";
    readObserverSnapshot.mockImplementation(async () => JSON.stringify({ ...parserGrid, layout }));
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
    layout = "pending";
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
    layout = "grid";
    await act(async () => {
      await vi.waitFor(() =>
        expect(writeTerminal).toHaveBeenCalledExactlyOnceWith(btoa("\x1bchello")),
      );
    });
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-flow"),
    ).toHaveLength(0);
    expect(byTestID(renderer, "terminal-composer").props.sendLabel).toBe("Send");
    expect(mounts.count).toBe(1);
    act(() => second.end());
    await flush();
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

    expect(toolsMenu(renderer).props.canRead).toBe(true);
    act(() => (toolsMenu(renderer).props.onReadScreen as () => void)());
    await flush();
    expect(
      renderer.container.queryAll((element) => element.props.accessibilityViewIsModal === true),
    ).toHaveLength(1);

    act(() => stream.end());
    await flush();
    // After disconnecting, the menu can still read screen and the panel stays open so screen-reader users can inspect the last frame.
    expect(toolsMenu(renderer).props.canRead).toBe(true);
    expect(
      renderer.container.queryAll((element) => element.props.accessibilityViewIsModal === true),
    ).toHaveLength(1);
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

const LOCAL_CORE_OK: LocalCoreStatus = {
  state: "connected",
  generation: 1,
  freshness: "fresh",
  lastSyncedAt: 1_000,
};

function makeEnvState(
  overrides: Partial<MobileEnvironmentProjectionState> = {},
  projectionOverrides: Partial<EnvironmentProjectionState> = {},
): MobileEnvironmentProjectionState {
  const localCore = projectionOverrides.localCore ?? LOCAL_CORE_OK;
  const projection: EnvironmentProjectionState = {
    revision: 1,
    generation: 1,
    localCore,
    machines: [],
    directory: {
      environmentId: "env",
      name: "MacBook Pro",
      freshness: localCore.freshness,
      coreStatus: localCore,
      cores: [{ coreId: "core", name: "默认 core", freshness: localCore.freshness, terminals: [] }],
    },
    ...projectionOverrides,
  };
  return {
    phase: "ready",
    projection,
    waiting: undefined,
    refusal: undefined,
    transport: "connected",
    coreUnavailable: false,
    updatedAt: 1_000,
    disconnectedAt: undefined,
    recoveries: 0,
    ...overrides,
  };
}

describe("TerminalObserver SIGO-263 四范围故障与首帧/旧代次门控", () => {
  beforeEach(() => {
    mounts.count = 0;
    for (const fn of Object.values(channel)) fn.mockClear();
    channel.take.mockReset();
    vi.mocked(openTerminalChannel).mockReset();
  });

  it("重连后新首帧到达前阻止输入，首帧就绪后按隐式接管在新通道恢复发送", async () => {
    const first = new TerminalStream();
    const second = new TerminalStream();
    let calls = 0;
    vi.mocked(openTerminalChannel).mockImplementation(() => {
      calls += 1;
      return openWith(() => (calls === 1 ? first : second).events())();
    });
    channel.take.mockImplementation(async () => {
      const taken = controlEvent("self", 3);
      second.push(taken);
      return taken;
    });

    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const env = environment();
    act(() =>
      renderer.render(
        <Harness
          environment={env}
          environmentState={makeEnvState()}
          onAccessRequired={vi.fn()}
          initialDraft="echo recovered"
          initialUnconfirmed
        />,
      ),
    );
    await openTerminal(renderer);
    layoutTerminal(renderer);

    // Normal observation in the first generation
    act(() => {
      first.push(controlEvent("other"));
      first.push(resizeEvent);
      first.push(dataEvent);
    });
    await flush();
    expect(byTestID(renderer, "terminal-reply-unconfirmed")).toBeDefined();

    // Stream disconnected
    act(() => first.end());
    await flush();

    // Reconnected but new first frame data not yet received (only control and resize arrived)
    act(() =>
      renderer.render(
        <Harness
          environment={env}
          environmentState={makeEnvState({ recoveries: 1 })}
          onAccessRequired={vi.fn()}
          reconnectToken={1}
          initialDraft="echo recovered"
          initialUnconfirmed
        />,
      ),
    );
    await flush();
    act(() => {
      second.push(controlEvent("other", 2));
      second.push(resizeEvent);
    });
    await flush();

    // First frame not ready: still blocks sending, native terminal not remounted, replyUnconfirmed preserved without auto-replay
    expect(mounts.count).toBe(1);
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-connection-banner"),
    ).toHaveLength(0);
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-loading"),
    ).toHaveLength(0);
    const composerBeforeFrame = byTestID(renderer, "terminal-composer");
    expect(composerBeforeFrame.props.ready).toBe(false);
    act(() => (composerBeforeFrame.props.onSend as () => void)());
    await flush();
    expect(channel.take).not.toHaveBeenCalled();
    expect(channel.input).not.toHaveBeenCalled();

    // New generation's first frame arrived
    act(() => second.push({ kind: "data", data: new TextEncoder().encode("fresh-frame") }));
    await flush();
    expect(channel.input).not.toHaveBeenCalled(); // Never auto-replay

    // Manually send draft after first frame is ready: implicit take control runs on the new channel and input carries the new epoch
    const composerReady = byTestID(renderer, "terminal-composer");
    expect(composerReady.props.ready).toBe(true);
    act(() => (composerReady.props.onSend as () => void)());
    await flush();

    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(channel.input).toHaveBeenCalledTimes(1);
    expect(channel.input.mock.calls[0]?.[0]).toBe(3);
    act(() => renderer.unmount());
  });

  it("目录滞后（freshness: stale）时已打开终端继续正常查看和输入", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    channel.take.mockImplementation(async () => {
      const taken = controlEvent("self", 2);
      stream.push(taken);
      return taken;
    });

    const staleState = makeEnvState({}, { localCore: { ...LOCAL_CORE_OK, freshness: "stale" } });
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <Harness
          environment={environment()}
          environmentState={staleState}
          onAccessRequired={vi.fn()}
          initialDraft="still-working"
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

    expect(
      renderer.container.queryAll((el) => el.props.testID === "terminal-connection-banner"),
    ).toHaveLength(0);
    act(() => (byTestID(renderer, "terminal-composer").props.onSend as () => void)());
    await flush();
    expect(channel.input).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("机器目标掉线只影响该机器窗格，不影响本机或其他在线机器；恢复后自动重连并等首帧", async () => {
    const first = new TerminalStream();
    const second = new TerminalStream();
    let calls = 0;
    vi.mocked(openTerminalChannel).mockImplementation(() => {
      calls += 1;
      return openWith(() => (calls === 1 ? first : second).events())();
    });
    const env = environment();
    const machineAUp = {
      id: "machine-a",
      name: "alpha",
      sourceCoreId: "core",
      state: "connected" as const,
      freshness: "fresh" as const,
      since: null,
      why: null,
      host: "alpha",
      version: "0.1.22",
    };
    const machineBDown = {
      id: "machine-b",
      name: "beta",
      sourceCoreId: "core",
      state: "unreachable" as const,
      freshness: "stale" as const,
      since: 2_000,
      why: "ssh closed",
      host: "beta",
      version: "0.1.22",
    };

    const renderer = createRoot({ textComponentTypes: ["Text"] });
    // Viewing machine-a while machine-b is already offline: machine-a should work normally
    act(() =>
      renderer.render(
        <Harness
          environment={env}
          coreId="machine-a"
          environmentState={makeEnvState({}, { machines: [machineAUp, machineBDown] })}
          onAccessRequired={vi.fn()}
        />,
      ),
    );
    await openTerminal(renderer);
    layoutTerminal(renderer);
    act(() => {
      first.push(controlEvent("other"));
      first.push(resizeEvent);
      first.push(dataEvent);
    });
    await flush();

    expect(
      renderer.container.queryAll((el) => el.props.testID === "terminal-connection-banner"),
    ).toHaveLength(0);

    // Now machine-a also goes offline: show machine target banner and block input
    act(() =>
      renderer.render(
        <Harness
          environment={env}
          coreId="machine-a"
          environmentState={makeEnvState(
            {},
            { machines: [{ ...machineAUp, state: "unreachable" }, machineBDown] },
          )}
          onAccessRequired={vi.fn()}
        />,
      ),
    );
    await flush();

    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-connection-banner"),
    ).toHaveLength(0);
    const machineOutageComposer = byTestID(renderer, "terminal-composer");
    expect(machineOutageComposer.props.ready).toBe(false);
    expect(machineOutageComposer.props.readOnly).toBe(false);
    expect(machineOutageComposer.props.statusLabel).toBeUndefined();

    // machine-a back online: auto-reconnect and wait for fresh first frame
    act(() =>
      renderer.render(
        <Harness
          environment={env}
          coreId="machine-a"
          environmentState={makeEnvState({}, { machines: [machineAUp, machineBDown] })}
          onAccessRequired={vi.fn()}
        />,
      ),
    );
    await flush();
    expect(openTerminalChannel).toHaveBeenCalledTimes(2);
    expect(mounts.count).toBe(1);

    act(() => {
      second.push(controlEvent("other"));
      second.push(resizeEvent);
      second.push(dataEvent);
    });
    await flush();
    expect(
      renderer.container.queryAll((el) => el.props.testID === "terminal-connection-banner"),
    ).toHaveLength(0);
    expect(byTestID(renderer, "terminal-composer").props.statusLabel).toBeUndefined();
    expect(channel.input).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it("前后台切换（active false -> true）保持原生终端挂载与最后画面，回前台重连且设备撤销立即退出", async () => {
    const first = new TerminalStream();
    const second = new TerminalStream();
    let calls = 0;
    vi.mocked(openTerminalChannel).mockImplementation(() => {
      calls += 1;
      return openWith(() => (calls === 1 ? first : second).events())();
    });
    const env = environment();
    const onAccessRequired = vi.fn();
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <Harness
          environment={env}
          environmentState={makeEnvState()}
          active
          onAccessRequired={onAccessRequired}
        />,
      ),
    );
    await openTerminal(renderer);
    act(() => {
      first.push(controlEvent());
      first.push(resizeEvent);
      first.push(dataEvent);
    });
    await flush();
    expect(mounts.count).toBe(1);

    // Enter background: keep native terminal mounted and safely abort the stream
    act(() =>
      renderer.render(
        <Harness
          environment={env}
          environmentState={makeEnvState()}
          active={false}
          onAccessRequired={onAccessRequired}
        />,
      ),
    );
    await flush();
    expect(mounts.count).toBe(1);

    // Return to foreground: auto-recreate observation stream
    act(() =>
      renderer.render(
        <Harness
          environment={env}
          environmentState={makeEnvState()}
          active
          onAccessRequired={onAccessRequired}
        />,
      ),
    );
    await flush();
    expect(openTerminalChannel).toHaveBeenCalledTimes(2);
    expect(mounts.count).toBe(1);

    // Device authorization revoked: immediately hand over to refusal screen
    act(() =>
      renderer.render(
        <Harness
          environment={env}
          environmentState={{
            ...makeEnvState(),
            phase: "refused",
            refusal: "device_revoked",
            transport: "unauthorized",
            projection: undefined,
          }}
          active
          onAccessRequired={onAccessRequired}
        />,
      ),
    );
    await flush();
    expect(onAccessRequired).toHaveBeenCalledWith("device_revoked");
    act(() => renderer.unmount());
  });

  it("机器目标身份失配时显示身份变化横幅、锁定只读草稿且不自动重连", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const env = environment();
    const renderer = createRoot({ textComponentTypes: ["Text"] });

    act(() =>
      renderer.render(
        <Harness
          environment={env}
          coreId="machine-a"
          environmentState={makeEnvState(
            {},
            {
              machines: [
                {
                  id: "machine-a",
                  name: "alpha",
                  sourceCoreId: "core",
                  state: "connected",
                  freshness: "fresh",
                  since: null,
                  why: null,
                  host: "alpha",
                  version: "0.1.22",
                },
              ],
            },
          )}
          onAccessRequired={vi.fn()}
          onSpaces={vi.fn()}
        />,
      ),
    );
    await openTerminal(renderer);
    act(() => {
      stream.push(controlEvent("other"));
      stream.push(resizeEvent);
      stream.push(dataEvent);
    });
    await flush();

    act(() =>
      renderer.render(
        <Harness
          environment={env}
          coreId="machine-a"
          environmentState={makeEnvState(
            {},
            {
              machines: [
                {
                  id: "machine-a",
                  name: "alpha",
                  sourceCoreId: "core",
                  state: "identity_mismatch",
                  freshness: "stale",
                  since: 5_000,
                  why: "identity changed",
                  host: "alpha",
                  version: "0.1.22",
                  expectedId: "machine-a",
                  actualId: "machine-a-new",
                },
              ],
            },
          )}
          onAccessRequired={vi.fn()}
          onSpaces={vi.fn()}
        />,
      ),
    );
    await flush();

    expect(textOf(byTestID(renderer, "terminal-connection-banner"))).toContain(
      "Remote machine identity changed",
    );
    expect(byTestID(renderer, "terminal-connection-banner-button").props.accessibilityLabel).toBe(
      "Back to Spaces",
    );
    const mismatchNotice = textOf(byTestID(renderer, "terminal-draft-notice"));
    expect(mismatchNotice).toContain("return to Spaces");
    expect(mismatchNotice).not.toContain("Unsent");
    const mismatchComposer = byTestID(renderer, "terminal-composer");
    expect(mismatchComposer.props.readOnly).toBe(true);
    expect(mismatchComposer.props.statusLabel).toBe("Unsent");
    expect(openTerminalChannel).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("hides the composer when remote machine identity mismatches and draft is empty", async () => {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const env = environment();
    const renderer = createRoot({ textComponentTypes: ["Text"] });

    act(() =>
      renderer.render(
        <Harness
          environment={env}
          coreId="machine-a"
          initialDraft=""
          environmentState={makeEnvState(
            {},
            {
              machines: [
                {
                  id: "machine-a",
                  name: "alpha",
                  sourceCoreId: "core",
                  state: "identity_mismatch",
                  freshness: "stale",
                  since: 5_000,
                  why: "identity changed",
                  host: "alpha",
                  version: "0.1.22",
                  expectedId: "machine-a",
                  actualId: "machine-a-new",
                },
              ],
            },
          )}
          onAccessRequired={vi.fn()}
          onSpaces={vi.fn()}
        />,
      ),
    );
    await openTerminal(renderer);

    expect(textOf(byTestID(renderer, "terminal-connection-banner"))).toContain(
      "Remote machine identity changed",
    );
    expect(
      renderer.container.queryAll((element) => element.props.testID === "terminal-composer"),
    ).toHaveLength(0);
    expect(
      renderer.container.queryAll((element) => element.props.testID === "terminal-draft-notice"),
    ).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("本机 core 失联时显示本机 core 横幅并阻止输入，恢复后自动重附着", async () => {
    const first = new TerminalStream();
    const second = new TerminalStream();
    let calls = 0;
    vi.mocked(openTerminalChannel).mockImplementation(() => {
      calls += 1;
      return openWith(() => (calls === 1 ? first : second).events())();
    });
    const env = environment();
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <Harness environment={env} environmentState={makeEnvState()} onAccessRequired={vi.fn()} />,
      ),
    );
    await openTerminal(renderer);
    act(() => {
      first.push(controlEvent("other"));
      first.push(resizeEvent);
      first.push(dataEvent);
    });
    await flush();

    // Local core unreachable
    act(() =>
      renderer.render(
        <Harness
          environment={env}
          environmentState={makeEnvState(
            {},
            { localCore: { ...LOCAL_CORE_OK, state: "reconnecting", freshness: "stale" } },
          )}
          onAccessRequired={vi.fn()}
        />,
      ),
    );
    await flush();
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "terminal-connection-banner"),
    ).toHaveLength(0);
    const localCoreComposer = byTestID(renderer, "terminal-composer");
    expect(localCoreComposer.props.ready).toBe(false);
    expect(localCoreComposer.props.readOnly).toBe(false);
    expect(localCoreComposer.props.statusLabel).toBeUndefined();

    // Local core recovered
    act(() =>
      renderer.render(
        <Harness
          environment={env}
          environmentState={makeEnvState(
            { recoveries: 1 },
            { localCore: { ...LOCAL_CORE_OK, generation: 2 } },
          )}
          onAccessRequired={vi.fn()}
        />,
      ),
    );
    await flush();
    expect(openTerminalChannel).toHaveBeenCalledTimes(2);
    expect(mounts.count).toBe(1);
    act(() => renderer.unmount());
  });
});

describe("terminal modes reported by the native view", () => {
  const primary: TerminalModes = {
    alternateScreen: false,
    bracketedPaste: false,
    applicationCursorKeys: false,
    kittyKeyboardFlags: 0,
  };
  const vim: TerminalModes = {
    alternateScreen: true,
    bracketedPaste: true,
    applicationCursorKeys: true,
    kittyKeyboardFlags: 0,
  };

  beforeEach(() => {
    readObserverSnapshot.mockReset().mockResolvedValue(null);
    writeTerminal.mockReset().mockResolvedValue(undefined);
    for (const fn of Object.values(channel)) fn.mockClear();
    channel.take.mockReset();
    vi.mocked(openTerminalChannel).mockReset();
  });

  async function observe(onTerminalModes = vi.fn<(modes: TerminalModes) => void>()) {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <Harness
          environment={environment()}
          onAccessRequired={vi.fn()}
          onTerminalModes={onTerminalModes}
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
    const report = (nativeEvent: unknown) => {
      act(() => {
        byTestID(renderer, "native-terminal").props.onTerminalModes({ nativeEvent });
      });
    };
    return { renderer, stream, report, onTerminalModes };
  }

  it("follows alternate and primary screen changes as full-screen programs open and close", async () => {
    const { renderer, stream, report, onTerminalModes } = await observe();
    expect(onTerminalModes).not.toHaveBeenCalled();

    report(vim);
    report(primary);
    report({ ...vim, applicationCursorKeys: false, bracketedPaste: false });
    report(primary);
    expect(onTerminalModes.mock.calls.map(([modes]) => modes.alternateScreen)).toEqual([
      true,
      false,
      true,
      false,
    ]);
    act(() => stream.end());
    await flush();
    act(() => renderer.unmount());
  });

  it("takes the first native report after a replay as the state of an already running program", async () => {
    const { renderer, stream, report, onTerminalModes } = await observe();
    // The core replay of a running vim contains `ESC [ ? 1049 h`; the page itself does not parse it.
    act(() => stream.push({ kind: "data", data: new TextEncoder().encode("\u001b[?1049h") }));
    await flush();
    expect(onTerminalModes).not.toHaveBeenCalled();

    report(vim);
    expect(onTerminalModes).toHaveBeenCalledExactlyOnceWith(vim);
    act(() => stream.end());
    await flush();
    act(() => renderer.unmount());
  });

  it("ignores malformed native reports", async () => {
    const { renderer, stream, report, onTerminalModes } = await observe();
    report({ alternateScreen: "yes" });
    report(undefined);
    expect(onTerminalModes).not.toHaveBeenCalled();
    act(() => stream.end());
    await flush();
    act(() => renderer.unmount());
  });

  it("hands the native input modes to the key bar", async () => {
    const { renderer, stream, report } = await observe();
    const keyBar = () => {
      const matches = renderer.container.queryAll((node) => node.type === "TerminalKeyBar");
      expect(matches).toHaveLength(1);
      return matches[0] as TestInstance;
    };
    expect(keyBar().props.modes).toEqual(primary);

    report({ ...primary, applicationCursorKeys: true, kittyKeyboardFlags: 1 });
    expect(keyBar().props.modes).toEqual({
      ...primary,
      applicationCursorKeys: true,
      kittyKeyboardFlags: 1,
    });
    act(() => stream.end());
    await flush();
    act(() => renderer.unmount());
  });

  it.each([
    ["the native view reports it", true, true],
    ["only the output stream enables it", false, false],
  ])("wraps a pasted image in bracketed paste only when %s", async (_name, native, bracketed) => {
    channel.take.mockReset().mockResolvedValue({ owner: "self", epoch: 2, viewers: [] });
    channel.pasteImage.mockReset().mockResolvedValue("done");
    const { renderer, stream, report } = await observe();
    act(() => stream.push({ kind: "data", data: new TextEncoder().encode("\u001b[?2004h") }));
    await flush();
    if (native) report({ ...primary, bracketedPaste: true });

    const paste = renderer.container.queryAll((node) => node.type === "TerminalSystemPaste")[0];
    const operation: TerminalClipboardOperation | undefined = paste?.props.onStart();
    if (!operation) throw new Error("The terminal did not offer paste.");
    const receipt = operation.complete({ kind: "image", type: "image/png", data: "AAEC" });
    await flush();
    await act(async () => {
      await receipt.catch(() => undefined);
    });
    expect(channel.pasteImage).toHaveBeenCalledTimes(1);
    expect(channel.pasteImage.mock.calls[0]?.[1]).toMatchObject({ bracketed });
    act(() => stream.end());
    await flush();
    act(() => renderer.unmount());
  });
});

function operationGate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("图片粘贴的观察生命周期", () => {
  it.each(["接管回执前断线", "发出图片记录后断线", "发出图片记录后退后台"] as const)(
    "%s根据实际发送阶段保留反馈",
    async (scenario) => {
      const first = new TerminalStream();
      const resumed = new TerminalStream();
      vi.mocked(openTerminalChannel)
        .mockReset()
        .mockImplementationOnce(openWith(() => first.events()))
        .mockImplementationOnce(openWith(() => resumed.events()));
      const renderer = createRoot({ textComponentTypes: ["Text"] });
      const probe = operationGate();
      const server = operationGate();
      const taken: ChannelControl = { owner: "self", epoch: 2, viewers: [] };
      channel.take.mockReset().mockImplementation(async () => {
        if (scenario === "接管回执前断线") await server.promise;
        return taken;
      });
      channel.pasteImage.mockReset().mockImplementation(async () => {
        await server.promise;
        throw new Error("连接已关闭");
      });
      const env = { ...environment(), join: vi.fn(() => probe.promise) };
      const onAccessRequired = vi.fn();
      const render = (active: boolean) => {
        act(() =>
          renderer.render(
            <Harness active={active} environment={env} onAccessRequired={onAccessRequired} />,
          ),
        );
      };
      const startStream = async (stream: TerminalStream) => {
        await openTerminal(renderer);
        layoutTerminal(renderer);
        act(() => {
          stream.push(controlEvent("other"));
          stream.push(resizeEvent);
          stream.push(dataEvent);
        });
        await flush();
      };

      render(true);
      await startStream(first);
      const paste = renderer.container.queryAll((node) => node.type === "TerminalSystemPaste")[0];
      const operation: TerminalClipboardOperation | undefined = paste?.props.onStart();
      if (!operation) throw new Error("终端没有打开粘贴入口。");
      const receipt = operation.complete({ kind: "image", type: "image/png", data: "AAEC" });
      await flush();
      expect(channel.take).toHaveBeenCalledTimes(1);
      const notices = () =>
        renderer.container.queryAll((element) => element.props.testID === "terminal-paste-notice");

      const background = scenario === "发出图片记录后退后台";
      const expected = scenario === "接管回执前断线" ? [] : [terminalImageNotice.unknown];
      // Send image records only after take-control receipt, carrying the epoch from the receipt.
      expect(channel.pasteImage.mock.calls.map(([epoch]) => epoch)).toEqual(
        scenario === "接管回执前断线" ? [] : [2],
      );
      if (background) {
        render(false);
        await flush();
        render(true);
        await startStream(resumed);
      } else {
        act(() => first.end());
        await flush();
      }
      expect(env.join).toHaveBeenCalledTimes(background ? 0 : 1);
      expect(operation.signal.aborted).toBe(true);
      expect(notices().map(textOf)).toEqual(expected);

      await act(async () => {
        server.resolve();
        probe.resolve();
        await receipt;
      });
      expect(channel.pasteImage).toHaveBeenCalledTimes(scenario === "接管回执前断线" ? 0 : 1);
      expect(notices().map(textOf)).toEqual(expected);
      act(() => {
        first.end();
        resumed.end();
      });
      render(false);
    },
  );
});

describe("TerminalObserver per-terminal draft store (SIGO-613)", () => {
  it("preserves Terminal view draft per terminal across unmount/remount, isolates Chat view draft, and clears on confirmed send or access abort", async () => {
    terminalDrafts.clearAll();
    const controller = new AbortController();
    const env: EnvironmentConnection = {
      ...environment(),
      access: {
        scope: { origin: "https://example.test", environmentId: "env" },
        signal: controller.signal,
      },
    };
    const firstLink = {
      service: new URL("https://example.test"),
      environmentId: "env",
      reference: { environmentId: "env", coreId: "core", address: "t1" },
      href: "sigo://remote?environment=env&core=core&terminal=t1",
    };
    const secondLink = {
      service: new URL("https://example.test"),
      environmentId: "env",
      reference: { environmentId: "env", coreId: "core", address: "t2" },
      href: "sigo://remote?environment=env&core=core&terminal=t2",
    };

    function StoredObserver({ link }: { link: typeof firstLink }) {
      const [replyUnconfirmed, setReplyUnconfirmed] = useState(false);
      const latestPaste = useRef<TerminalClipboardOperation | undefined>(undefined);
      const [pasteNotice, setPasteNotice] = useState("");
      return (
        <TerminalObserver
          link={link}
          environment={env}
          active
          replyUnconfirmed={replyUnconfirmed}
          setReplyUnconfirmed={setReplyUnconfirmed}
          clipboardFeedback={{
            pasteNotice,
            setPasteNotice,
            isCurrentPaste: (paste) => latestPaste.current === paste,
            rememberPaste: (paste) => {
              latestPaste.current = paste;
            },
          }}
          onAccessRequired={vi.fn()}
          onRetry={() => undefined}
        />
      );
    }

    const streams = [
      new TerminalStream(),
      new TerminalStream(),
      new TerminalStream(),
      new TerminalStream(),
    ];
    vi.mocked(openTerminalChannel)
      .mockReset()
      .mockImplementationOnce(openWith(() => (streams[0] as TerminalStream).events()))
      .mockImplementationOnce(openWith(() => (streams[1] as TerminalStream).events()))
      .mockImplementationOnce(openWith(() => (streams[2] as TerminalStream).events()))
      .mockImplementationOnce(openWith(() => (streams[3] as TerminalStream).events()));
    channel.input.mockReset().mockResolvedValue(undefined);

    const openReady = async (renderer: Root, stream: TerminalStream) => {
      await openTerminal(renderer);
      layoutTerminal(renderer);
      act(() => {
        stream.push(controlEvent("self", 1));
        stream.push(resizeEvent);
        stream.push(dataEvent);
      });
      await flush();
    };

    try {
      // Seed an independent Chat draft on the same terminal.
      const firstTarget = terminalDraftTargetFromLink(firstLink);
      terminalDrafts.set(firstTarget, "chat", "chat draft stays separate");

      // Mount first terminal, type a Terminal view draft, then unmount.
      const firstRenderer = createRoot({ textComponentTypes: ["Text"] });
      act(() => firstRenderer.render(<StoredObserver link={firstLink} />));
      await openReady(firstRenderer, streams[0] as TerminalStream);
      expect(byTestID(firstRenderer, "terminal-composer").props.value).toBe("");
      act(() => byTestID(firstRenderer, "terminal-composer").props.onChangeText("pnpm test"));
      expect(byTestID(firstRenderer, "terminal-composer").props.value).toBe("pnpm test");
      act(() => {
        (streams[0] as TerminalStream).end();
        firstRenderer.unmount();
      });

      // Switch to a second terminal: starts with its own empty draft.
      const secondRenderer = createRoot({ textComponentTypes: ["Text"] });
      act(() => secondRenderer.render(<StoredObserver link={secondLink} />));
      await openReady(secondRenderer, streams[1] as TerminalStream);
      expect(byTestID(secondRenderer, "terminal-composer").props.value).toBe("");
      act(() => byTestID(secondRenderer, "terminal-composer").props.onChangeText("git diff"));
      act(() => {
        (streams[1] as TerminalStream).end();
        secondRenderer.unmount();
      });

      // Remount first terminal: its Terminal draft is preserved, and Chat draft is untouched.
      const remounted = createRoot({ textComponentTypes: ["Text"] });
      act(() => remounted.render(<StoredObserver link={firstLink} />));
      await openReady(remounted, streams[2] as TerminalStream);
      expect(byTestID(remounted, "terminal-composer").props.value).toBe("pnpm test");
      expect(terminalDrafts.get(firstTarget, "chat")).toBe("chat draft stays separate");

      // Confirmed send clears the Terminal draft while leaving Chat draft intact.
      act(() => byTestID(remounted, "terminal-composer").props.onSend());
      await flush();
      expect(channel.input).toHaveBeenCalledTimes(1);
      expect(byTestID(remounted, "terminal-composer").props.value).toBe("");
      expect(terminalDrafts.get(firstTarget, "terminal")).toBe("");
      expect(terminalDrafts.get(firstTarget, "chat")).toBe("chat draft stays separate");

      // Type another draft, then abort the environment access signal -> cleared immediately.
      act(() => byTestID(remounted, "terminal-composer").props.onChangeText("secret command"));
      expect(byTestID(remounted, "terminal-composer").props.value).toBe("secret command");
      act(() => controller.abort());
      expect(byTestID(remounted, "terminal-composer").props.value).toBe("");
      act(() => {
        (streams[2] as TerminalStream).end();
        remounted.unmount();
      });

      // Second terminal's draft stayed isolated before unmount; clearAll cleans up in finally.
      expect(terminalDrafts.get(terminalDraftTargetFromLink(secondLink), "terminal")).toBe(
        "git diff",
      );
    } finally {
      terminalDrafts.clearAll();
    }
  });
});

describe("TerminalObserver message box draft and history on the device (SIGO-716)", () => {
  it("restores the draft after a restart, records the confirmed send, and recalls it with hardware Up", async () => {
    localStorage.clear();
    terminalDrafts.clearAll();
    const link = {
      service: new URL("https://example.test"),
      environmentId: "env",
      reference: { environmentId: "env", coreId: "core", address: "t9" },
      href: "sigo://remote?environment=env&core=core&terminal=t9",
    };
    const target = terminalDraftTargetFromLink(link);
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel)
      .mockReset()
      .mockImplementationOnce(openWith(() => stream.events()));
    channel.input.mockReset().mockResolvedValue(undefined);

    // A draft written before the app was killed is only on the device.
    terminalDrafts.set(target, "terminal", "half-written prompt");
    terminalDrafts.clearAll();

    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const historyKeys = () => {
      const [keys] = renderer.container.queryAll(
        (element) => element.type === "TerminalHistoryKeys",
      );
      if (!keys) throw new Error("TerminalHistoryKeys is not rendered");
      return keys;
    };
    try {
      act(() =>
        renderer.render(
          <TerminalObserver
            link={link}
            environment={environment()}
            active
            replyUnconfirmed={false}
            setReplyUnconfirmed={() => undefined}
            clipboardFeedback={{
              pasteNotice: "",
              setPasteNotice: () => undefined,
              isCurrentPaste: () => false,
              rememberPaste: () => undefined,
            }}
            onAccessRequired={vi.fn()}
            onRetry={() => undefined}
          />,
        ),
      );
      await openTerminal(renderer);
      layoutTerminal(renderer);
      act(() => {
        stream.push(controlEvent("self", 1));
        stream.push(resizeEvent);
        stream.push(dataEvent);
      });
      await flush();
      expect(byTestID(renderer, "terminal-composer").props.value).toBe("half-written prompt");
      expect(historyKeys().props.enabled).toBe(false);

      act(() => byTestID(renderer, "terminal-composer").props.onSend());
      await flush();
      expect(channel.input).toHaveBeenCalledTimes(1);
      expect(byTestID(renderer, "terminal-composer").props.value).toBe("");
      terminalDrafts.clearAll();
      expect(terminalDrafts.get(target, "terminal")).toBe("");

      // Up in the empty box recalls the send; typing over it stops the recall.
      expect(historyKeys().props.enabled).toBe(true);
      act(() => (historyKeys().props.onKey as (direction: string) => void)("previous"));
      expect(byTestID(renderer, "terminal-composer").props.value).toBe("half-written prompt");
      expect(historyKeys().props.enabled).toBe(true);
      act(() => (historyKeys().props.onKey as (direction: string) => void)("next"));
      expect(byTestID(renderer, "terminal-composer").props.value).toBe("");
      act(() => byTestID(renderer, "terminal-composer").props.onChangeText("new"));
      expect(historyKeys().props.enabled).toBe(false);
    } finally {
      act(() => {
        stream.end();
        renderer.unmount();
      });
      terminalDrafts.clearAll();
      localStorage.clear();
    }
  });
});

describe("one input surface: message box and direct typing (SIGO-717)", () => {
  const pane = (coreId = "core") =>
    terminalDraftTargetFromLink({
      service: new URL("https://example.test"),
      environmentId: "env",
      reference: { environmentId: "env", coreId, address: "t1" },
      href: `sigo://remote?environment=env&core=${coreId}&terminal=t1`,
    });

  beforeEach(() => {
    for (const fn of Object.values(channel)) fn.mockReset();
    channel.input.mockResolvedValue(undefined);
    vi.mocked(openTerminalChannel).mockReset();
    writeTerminal.mockReset().mockResolvedValue(undefined);
    readObserverSnapshot.mockReset().mockResolvedValue(null);
    terminalInputWays.forget(pane());
    terminalInputWays.forget(pane("core-2"));
  });

  /** Opens a phone terminal another device controls; `take` hands control to this device. */
  async function observePhone(props: Partial<HarnessProps> = {}) {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    channel.take.mockImplementation(async () => {
      const taken = controlEvent("self", 2);
      stream.push(taken);
      return taken;
    });
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    const render = (next: Partial<HarnessProps> = {}) =>
      act(() =>
        renderer.render(
          <Harness environment={environment()} onAccessRequired={vi.fn()} {...props} {...next} />,
        ),
      );
    render();
    await openTerminal(renderer);
    layoutTerminal(renderer);
    act(() => {
      stream.push(controlEvent("other"));
      stream.push(resizeEvent);
      stream.push(dataEvent);
    });
    await flush();
    const composer = () => byTestID(renderer, "terminal-composer");
    const native = () => byTestID(renderer, "native-terminal");
    const keyBar = () => {
      const matches = renderer.container.queryAll((node) => node.type === "TerminalKeyBar");
      expect(matches).toHaveLength(1);
      return matches[0] as TestInstance;
    };
    const switchWay = async () => {
      act(() => (keyBar().props.inputSwitch as { onPress: () => void }).onPress());
      await flush();
    };
    const close = async () => {
      act(() => stream.end());
      await flush();
      act(() => renderer.unmount());
    };
    return { renderer, stream, render, composer, native, keyBar, switchWay, close };
  }

  it("defaults to the message box: the terminal view stays read-only and the key bar always shows with the switch", async () => {
    const { composer, native, keyBar, close } = await observePhone();
    expect(composer().props.inputHidden).toBe(false);
    expect(native().props.readOnly).toBe(true);
    expect(keyBar().props.inputSwitch).toMatchObject({ way: "messageBox" });

    // Native keys are ignored while the message box is the way of typing.
    act(() => native().props.onInput({ nativeEvent: { data: btoa("x") } }));
    await flush();
    expect(channel.take).not.toHaveBeenCalled();
    expect(channel.input).not.toHaveBeenCalled();
    await close();
  });

  it("after switching, keys go straight to the terminal: the first key takes control and Return sends Enter", async () => {
    const { composer, native, keyBar, switchWay, close } = await observePhone();
    await switchWay();
    expect(composer().props.inputHidden).toBe(true);
    expect(native().props.readOnly).toBe(false);
    expect(keyBar().props.inputSwitch).toMatchObject({ way: "directTyping" });

    act(() => native().props.onInput({ nativeEvent: { data: btoa("l") } }));
    await flush();
    await flush();
    expect(channel.take).toHaveBeenCalledTimes(1);
    act(() => native().props.onInput({ nativeEvent: { data: btoa("\r") } }));
    await flush();
    expect(
      channel.input.mock.calls.map(([epoch, bytes]) => [epoch, Array.from(bytes as Uint8Array)]),
    ).toEqual([
      [2, [0x6c]],
      [2, [0x0d]],
    ]);
    // The draft is untouched by direct typing.
    expect(composer().props.value).toBe("kept draft");

    await switchWay();
    expect(composer().props.inputHidden).toBe(false);
    await close();
  });

  it("IME composition in direct typing neither sends nor takes control until the text is committed (SIGO-721)", async () => {
    const { native, switchWay, close } = await observePhone();
    await switchWay();
    // The native view keeps composing text to itself: focusing and composing fire no input event.
    expect(native().props.readOnly).toBe(false);
    await flush();
    expect(channel.take).not.toHaveBeenCalled();
    expect(channel.input).not.toHaveBeenCalled();

    // The IME commits the candidate: one input event with its UTF-8 bytes takes control and sends them.
    const committed = new TextEncoder().encode("你好");
    act(() =>
      native().props.onInput({ nativeEvent: { data: Buffer.from(committed).toString("base64") } }),
    );
    await flush();
    await flush();
    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(
      channel.input.mock.calls.map(([epoch, bytes]) => [epoch, Array.from(bytes as Uint8Array)]),
    ).toEqual([[2, [0xe4, 0xbd, 0xa0, 0xe5, 0xa5, 0xbd]]]);
    await close();
  });

  it("key bar keys go to the terminal while the message box holds a draft, and leave the draft alone", async () => {
    const { composer, keyBar, close } = await observePhone();
    act(() => (keyBar().props.onKeys as (bytes: number[]) => void)([0x09]));
    await flush();
    await flush();
    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(channel.input.mock.calls.map(([, bytes]) => Array.from(bytes as Uint8Array))).toEqual([
      [0x09],
    ]);
    expect(composer().props.value).toBe("kept draft");
    await close();
  });

  it("while observing, writing a draft does not take control; sending does, and the placeholder says so", async () => {
    const { composer, close } = await observePhone({ initialDraft: "" });
    expect(composer().props.placeholder).toBe("Message · sending takes control");
    act(() => composer().props.onChangeText("run the tests"));
    await flush();
    expect(channel.take).not.toHaveBeenCalled();

    act(() => composer().props.onSend());
    await flush();
    await flush();
    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(channel.input).toHaveBeenCalledExactlyOnceWith(2, [
      new TextEncoder().encode("run the tests\r"),
    ]);
    expect(composer().props.placeholder).toBe("Message");
    await close();
  });

  it("Send with an empty message box sends Enter, so a choice can be confirmed without the keyboard", async () => {
    const { composer, close } = await observePhone({ initialDraft: "" });
    expect(composer().props.allowEmptySend).toBe(true);
    act(() => composer().props.onSend());
    await flush();
    await flush();
    expect(channel.input).toHaveBeenCalledExactlyOnceWith(2, [Uint8Array.of(0x0d)]);
    await close();
  });

  it("uses the expandable message box: Return sends at line height, and the box expands for new lines", async () => {
    const { composer, close } = await observePhone({ initialDraft: "" });
    expect(composer().props).toMatchObject({ returnSends: true, expandable: true });
    expect(composer().props.answers).toBeUndefined();
    await close();
  });

  it("remembers a manual switch for the pane until the pane closes", async () => {
    const first = await observePhone();
    await first.switchWay();
    await first.close();

    const again = await observePhone();
    expect(again.keyBar().props.inputSwitch).toMatchObject({ way: "directTyping" });
    await again.close();

    const other = await observePhone({ coreId: "core-2" });
    expect(other.keyBar().props.inputSwitch).toMatchObject({ way: "messageBox" });
    await other.close();

    terminalInputWays.forget(pane());
    const reopened = await observePhone();
    expect(reopened.keyBar().props.inputSwitch).toMatchObject({ way: "messageBox" });
    await reopened.close();
  });

  describe("Insert without Enter and History (SIGO-718)", () => {
    type SendOption = { label: string; detail?: string; onPress: () => void };
    type History = { load: () => readonly string[]; onChoose: (text: string) => void };
    const insertOption = (composer: TestInstance) => {
      const options = composer.props.sendOptions as SendOption[] | undefined;
      expect(options?.map(({ label, detail }) => ({ label, detail }))).toEqual([
        { label: "Insert without Enter", detail: "Then type in terminal" },
      ]);
      return (options as SendOption[])[0] as SendOption;
    };

    beforeEach(() => {
      localStorage.clear();
      terminalHistory.forget(pane());
    });

    it("Insert without Enter sends the draft without Enter, switches to direct typing, clears the draft, and records it", async () => {
      const { composer, native, keyBar, close } = await observePhone({
        initialDraft: "git commit -m",
      });
      act(() => insertOption(composer()).onPress());
      await flush();
      await flush();
      expect(channel.take).toHaveBeenCalledTimes(1);
      expect(
        channel.input.mock.calls.map(([epoch, chunks]) => [
          epoch,
          (chunks as Uint8Array[]).map((chunk) => Array.from(chunk)),
        ]),
      ).toEqual([[2, [Array.from(new TextEncoder().encode("git commit -m"))]]]);
      expect(keyBar().props.inputSwitch).toMatchObject({ way: "directTyping" });
      expect(native().props.readOnly).toBe(false);
      expect(composer().props.value).toBe("");
      expect(terminalHistory.entries(pane())).toEqual(["git commit -m"]);
      await close();
    });

    it("a multi-line insert under bracketed paste ends with the closing bracket, not Enter", async () => {
      const { native, composer, close } = await observePhone({ initialDraft: "one\ntwo" });
      act(() =>
        native().props.onTerminalModes({
          nativeEvent: {
            alternateScreen: false,
            bracketedPaste: true,
            applicationCursorKeys: false,
            kittyKeyboardFlags: 0,
          },
        }),
      );
      act(() => insertOption(composer()).onPress());
      await flush();
      await flush();
      const sent = (channel.input.mock.calls[0]?.[1] as Uint8Array[]).flatMap((chunk) =>
        Array.from(chunk),
      );
      expect(new TextDecoder().decode(Uint8Array.from(sent))).toBe("\x1b[200~one\rtwo\x1b[201~");
      await close();
    });

    it("a rejected insert keeps the draft in the message box and does not switch", async () => {
      const { renderer, composer, keyBar, close } = await observePhone({
        initialDraft: "make test",
      });
      channel.input.mockRejectedValueOnce(new InputRejected("stale_epoch"));
      act(() => insertOption(composer()).onPress());
      await flush();
      await flush();
      expect(composer().props.value).toBe("make test");
      expect(byTestID(renderer, "terminal-draft-rejected")).toBeDefined();
      expect(keyBar().props.inputSwitch).toMatchObject({ way: "messageBox" });
      expect(terminalHistory.entries(pane())).toEqual([]);

      // Retry repeats the insert: still no Enter.
      const [retry] = renderer.container.queryAll(
        (node) => node.props.onPress !== undefined && node.children.includes("Retry"),
      );
      act(() => (retry?.props.onPress as () => void)());
      await flush();
      await flush();
      const last = channel.input.mock.calls.at(-1)?.[1] as Uint8Array[];
      expect(last.map((chunk) => Array.from(chunk))).toEqual([
        Array.from(new TextEncoder().encode("make test")),
      ]);
      expect(keyBar().props.inputSwitch).toMatchObject({ way: "directTyping" });
      await close();
    });

    it("an insert whose outcome is unknown keeps the draft and offers Retry, which still sends no Enter", async () => {
      const { renderer, composer, keyBar, close } = await observePhone({
        initialDraft: "make test",
      });
      channel.input.mockRejectedValueOnce(new Error("channel closed"));
      act(() => insertOption(composer()).onPress());
      await flush();
      await flush();
      expect(composer().props.value).toBe("make test");
      expect(byTestID(renderer, "terminal-draft-unconfirmed")).toBeDefined();
      expect(keyBar().props.inputSwitch).toMatchObject({ way: "messageBox" });

      const [retry] = renderer.container.queryAll(
        (node) => node.props.onPress !== undefined && node.children.includes("Retry"),
      );
      expect(retry).toBeDefined();
      act(() => (retry?.props.onPress as () => void)());
      await flush();
      await flush();
      const last = channel.input.mock.calls.at(-1)?.[1] as Uint8Array[];
      expect(last.map((chunk) => Array.from(chunk))).toEqual([
        Array.from(new TextEncoder().encode("make test")),
      ]);
      expect(composer().props.value).toBe("");
      expect(keyBar().props.inputSwitch).toMatchObject({ way: "directTyping" });
      await close();
    });

    it("offers no send options for an empty draft or on iPad", async () => {
      const phone = await observePhone({ initialDraft: "" });
      expect(phone.composer().props.sendOptions).toBeUndefined();
      await phone.close();
      const tablet = await observePhone({ tablet: true, keyboardInput: true });
      expect(tablet.composer().props.sendOptions).toBeUndefined();
      expect(tablet.composer().props.history).toBeUndefined();
      await tablet.close();
    });

    it("History lists this pane's sends newest first; choosing one fills the draft and sends nothing", async () => {
      terminalHistory.record(pane(), "git status");
      terminalHistory.record(pane(), "pnpm test");
      terminalHistory.record(pane("core-2"), "other pane");
      const { composer, close } = await observePhone({ initialDraft: "" });
      const history = composer().props.history as History;
      expect(composer().props.history).toMatchObject({
        label: "History",
        listLabel: "Recent sends to this pane",
      });
      expect(history.load()).toEqual(["pnpm test", "git status"]);
      act(() => history.onChoose("git status"));
      await flush();
      expect(composer().props.value).toBe("git status");
      expect(channel.take).not.toHaveBeenCalled();
      expect(channel.input).not.toHaveBeenCalled();
      await close();
    });
  });

  it("keeps the iPad layout: no switch or key bar, and the hardware keyboard path stays on", async () => {
    const { renderer, composer, native, close } = await observePhone({
      tablet: true,
      keyboardInput: true,
    });
    expect(renderer.container.queryAll((node) => node.type === "TerminalKeyBar")).toHaveLength(0);
    expect(composer().props.inputHidden).toBe(false);
    expect(native().props.readOnly).toBe(false);
    await close();
  });
});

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
      const taken = controlEvent("self", 3);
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
    act(() => (byTestID(renderer, "terminal-composer").props.onSend as () => void)());
    await flush();
    expect(channel.take).toHaveBeenCalledExactlyOnceWith({ cols: 20, rows: 8 });
    await settle();
    channel.resize.mockClear();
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
    return { renderer, keyboardUp, modes, canvas, stop };
  }

  it("keeps the PTY size in the normal screen and bottom-aligns the viewport", async () => {
    const { keyboardUp, canvas, stop } = await control();

    keyboardUp(true);
    await settle();
    expect(channel.resize).not.toHaveBeenCalled();
    // The last row ends at the bottom of the 64 pt frame above the input rows.
    const { height, marginTop = 0 } = canvas();
    expect(height + marginTop).toBe(64);

    keyboardUp(false, 160, 128);
    await settle();
    expect(channel.resize).not.toHaveBeenCalled();
    expect(canvas().marginTop ?? 0).toBe(0);
    await stop();
  });

  it("keeps the PTY size when the message box grows with the keyboard down (stories 28 and 30)", async () => {
    const { renderer, canvas, stop } = await control();
    const grow = (points: number, height: number) => {
      act(() =>
        (byTestID(renderer, "terminal-composer").props.onInputGrowth as (n: number) => void)(
          points,
        ),
      );
      layoutTerminal(renderer, 160, height);
    };

    // The expanded message box takes 64 pt from the terminal frame.
    grow(64, 64);
    await settle();
    expect(channel.resize).not.toHaveBeenCalled();
    const { height, marginTop = 0 } = canvas();
    expect(height + marginTop).toBe(64);

    grow(0, 128);
    await settle();
    expect(channel.resize).not.toHaveBeenCalled();
    expect(canvas().marginTop ?? 0).toBe(0);
    await stop();
  });

  it("fits a full-screen program to the space a grown message box leaves", async () => {
    const { renderer, modes, stop } = await control();
    modes(vim);
    act(() =>
      (byTestID(renderer, "terminal-composer").props.onInputGrowth as (n: number) => void)(64),
    );
    layoutTerminal(renderer, 160, 64);
    await settle();
    expect(channel.resize).toHaveBeenCalledExactlyOnceWith(3, {
      kind: "resize",
      cols: 20,
      rows: 4,
    });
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

describe("automatic switching for full-screen programs and hardware keyboards (SIGO-719)", () => {
  const pane = terminalDraftTargetFromLink({
    service: new URL("https://example.test"),
    environmentId: "env",
    reference: { environmentId: "env", coreId: "core", address: "t1" },
    href: "sigo://remote?environment=env&core=core&terminal=t1",
  });
  const primary: TerminalModes = {
    alternateScreen: false,
    bracketedPaste: true,
    applicationCursorKeys: false,
    kittyKeyboardFlags: 0,
  };
  const vim: TerminalModes = { ...primary, alternateScreen: true, applicationCursorKeys: true };

  beforeEach(() => {
    for (const fn of Object.values(channel)) fn.mockReset();
    channel.input.mockResolvedValue(undefined);
    vi.mocked(openTerminalChannel).mockReset();
    writeTerminal.mockReset().mockResolvedValue(undefined);
    readObserverSnapshot.mockReset().mockResolvedValue(null);
    terminalInputWays.forget(pane);
    hardwareKeyboard.set(false);
  });

  async function observePhone(props: Partial<HarnessProps> = {}) {
    const stream = new TerminalStream();
    vi.mocked(openTerminalChannel).mockImplementation(openWith(() => stream.events()));
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <Harness environment={environment()} onAccessRequired={vi.fn()} {...props} />,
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
    const native = () => byTestID(renderer, "native-terminal");
    const way = () => {
      const keyBar = renderer.container.queryAll((node) => node.type === "TerminalKeyBar")[0];
      return (keyBar?.props.inputSwitch as { way: string } | undefined)?.way;
    };
    const report = (modes: TerminalModes) => {
      act(() => native().props.onTerminalModes({ nativeEvent: modes }));
    };
    const switchWay = async () => {
      const keyBar = renderer.container.queryAll((node) => node.type === "TerminalKeyBar")[0];
      act(() => (keyBar?.props.inputSwitch as { onPress: () => void }).onPress());
      await flush();
    };
    const close = async () => {
      act(() => stream.end());
      await flush();
      act(() => renderer.unmount());
    };
    return { renderer, native, way, report, switchWay, close };
  }

  it("types directly while a full-screen program runs and returns to the message box when it exits", async () => {
    const { native, way, report, close } = await observePhone();
    report(primary);
    expect(way()).toBe("messageBox");

    report(vim);
    expect(way()).toBe("directTyping");
    expect(native().props.readOnly).toBe(false);

    report(primary);
    expect(way()).toBe("messageBox");
    expect(native().props.readOnly).toBe(true);
    await close();
  });

  it("keeps a manual switch made inside the program after it exits", async () => {
    const { way, report, switchWay, close } = await observePhone();
    report(vim);
    await switchWay();
    expect(way()).toBe("messageBox");

    report(vim);
    expect(way()).toBe("messageBox");
    report(primary);
    expect(way()).toBe("messageBox");

    report(vim);
    expect(way()).toBe("directTyping");
    await close();
  });

  it("opens a pane already in a full-screen program in direct typing, and keeps an override across reopening", async () => {
    const first = await observePhone();
    first.report(vim);
    expect(first.way()).toBe("directTyping");
    await first.switchWay();
    await first.close();

    const again = await observePhone();
    expect(again.way()).toBe("messageBox");
    // A fresh native view reports the screen once after the replay: same program, override kept.
    again.report(vim);
    expect(again.way()).toBe("messageBox");
    again.report(primary);
    expect(again.way()).toBe("messageBox");
    await again.close();
  });

  it("defaults to direct typing with a hardware keyboard attached and switches back when it detaches", async () => {
    hardwareKeyboard.set(true);
    const { native, way, close } = await observePhone();
    expect(way()).toBe("directTyping");
    expect(native().props.readOnly).toBe(false);

    act(() => hardwareKeyboard.set(false));
    expect(way()).toBe("messageBox");

    act(() => hardwareKeyboard.set(true));
    expect(way()).toBe("directTyping");
    await close();
  });

  it("keeps a manual switch made with the hardware keyboard attached after it detaches", async () => {
    hardwareKeyboard.set(true);
    const { way, switchWay, close } = await observePhone();
    await switchWay();
    expect(way()).toBe("messageBox");

    act(() => hardwareKeyboard.set(false));
    expect(way()).toBe("messageBox");
    await close();
  });

  it("leaves the iPad split layout alone", async () => {
    hardwareKeyboard.set(true);
    const { renderer, report, close } = await observePhone({ tablet: true, keyboardInput: true });
    report(vim);
    expect(renderer.container.queryAll((node) => node.type === "TerminalKeyBar")).toHaveLength(0);
    expect(byTestID(renderer, "terminal-composer").props.inputHidden).toBe(false);
    await close();
  });
});
