import {
  act,
  createElement,
  Fragment,
  useImperativeHandle,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { type Root } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EnvironmentConnection } from "./environment/connection.ts";
import { openTerminalChannel } from "./terminal-channel.ts";
import { terminalDrafts, terminalDraftTargetFromLink } from "./terminal-drafts.ts";
import { terminalMessageBoxes } from "./terminal-message-box-state.ts";
import { TerminalObserver } from "./terminal-observer.tsx";
import { TERMINAL_KEY_PAGES } from "./ui/patterns/terminal-key-bar/terminalKeys.ts";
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
  layoutTerminal,
  openTerminal,
  openWith,
  resizeEvent,
  TerminalStream,
} from "./test/terminal-observer-harness.tsx";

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

  it("encodes key bar keys with the native input modes", async () => {
    channel.take.mockReset().mockResolvedValue({ owner: "self", epoch: 2, viewers: [] });
    channel.input.mockReset().mockResolvedValue(undefined);
    const { renderer, stream, report } = await observe();
    const pressHome = async () => {
      const [bar] = renderer.container.queryAll((node) => node.type === "TerminalKeyBar");
      const home = TERMINAL_KEY_PAGES.flatMap((page) => page.keys).find(({ id }) => id === "home");
      act(() => bar?.props.onKey(home));
      await flush();
      await flush();
    };
    await pressHome();
    report({ ...primary, applicationCursorKeys: true });
    await pressHome();
    expect(
      channel.input.mock.calls.map(([, bytes]) => new TextDecoder().decode(bytes as Uint8Array)),
    ).toEqual(["\x1b[H", "\x1bOH"]);
    act(() => stream.end());
    await flush();
    act(() => renderer.unmount());
  });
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
      reference: { environmentId: "env", coreId: "core", terminalId: "t1" },
      href: "sigo://remote?environment=env&core=core&terminal=t1",
    };
    const secondLink = {
      service: new URL("https://example.test"),
      environmentId: "env",
      reference: { environmentId: "env", coreId: "core", terminalId: "t2" },
      href: "sigo://remote?environment=env&core=core&terminal=t2",
    };

    function StoredObserver({ link }: { link: typeof firstLink }) {
      const [replyUnconfirmed, setReplyUnconfirmed] = useState(false);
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
      for (const link of [firstLink, secondLink])
        terminalMessageBoxes.setOpen(terminalDraftTargetFromLink(link), true);

      // Mount first terminal, type a Terminal view draft, then unmount.
      const firstRenderer = createRoot({ textComponentTypes: ["Text"] });
      act(() => firstRenderer.render(<StoredObserver link={firstLink} />));
      await openReady(firstRenderer, streams[0] as TerminalStream);
      expect(byTestID(firstRenderer, "terminal-message-box").props.value).toBe("");
      act(() => byTestID(firstRenderer, "terminal-message-box").props.onChangeText("pnpm test"));
      expect(byTestID(firstRenderer, "terminal-message-box").props.value).toBe("pnpm test");
      act(() => {
        (streams[0] as TerminalStream).end();
        firstRenderer.unmount();
      });

      // Switch to a second terminal: starts with its own empty draft.
      const secondRenderer = createRoot({ textComponentTypes: ["Text"] });
      act(() => secondRenderer.render(<StoredObserver link={secondLink} />));
      await openReady(secondRenderer, streams[1] as TerminalStream);
      expect(byTestID(secondRenderer, "terminal-message-box").props.value).toBe("");
      act(() => byTestID(secondRenderer, "terminal-message-box").props.onChangeText("git diff"));
      act(() => {
        (streams[1] as TerminalStream).end();
        secondRenderer.unmount();
      });

      // Remount first terminal: its Terminal draft is preserved, and Chat draft is untouched.
      const remounted = createRoot({ textComponentTypes: ["Text"] });
      act(() => remounted.render(<StoredObserver link={firstLink} />));
      await openReady(remounted, streams[2] as TerminalStream);
      expect(byTestID(remounted, "terminal-message-box").props.value).toBe("pnpm test");
      expect(terminalDrafts.get(firstTarget, "chat")).toBe("chat draft stays separate");

      // Confirmed send clears the Terminal draft while leaving Chat draft intact.
      act(() => byTestID(remounted, "terminal-message-box").props.onSend());
      await flush();
      expect(channel.input).toHaveBeenCalledTimes(1);
      act(() => terminalMessageBoxes.setOpen(firstTarget, true));
      expect(byTestID(remounted, "terminal-message-box").props.value).toBe("");
      expect(terminalDrafts.get(firstTarget, "terminal")).toBe("");
      expect(terminalDrafts.get(firstTarget, "chat")).toBe("chat draft stays separate");

      // Type another draft, then abort the environment access signal -> cleared immediately.
      act(() => byTestID(remounted, "terminal-message-box").props.onChangeText("secret command"));
      expect(byTestID(remounted, "terminal-message-box").props.value).toBe("secret command");
      act(() => controller.abort());
      expect(byTestID(remounted, "terminal-message-box").props.value).toBe("");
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
      reference: { environmentId: "env", coreId: "core", terminalId: "t9" },
      href: "sigo://remote?environment=env&core=core&terminal=t9",
    };
    const target = terminalDraftTargetFromLink(link);
    terminalMessageBoxes.setOpen(target, true);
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
      expect(byTestID(renderer, "terminal-message-box").props.value).toBe("half-written prompt");
      expect(historyKeys().props.enabled).toBe(false);

      act(() => byTestID(renderer, "terminal-message-box").props.onSend());
      await flush();
      expect(channel.input).toHaveBeenCalledTimes(1);
      act(() => terminalMessageBoxes.setOpen(target, true));
      expect(byTestID(renderer, "terminal-message-box").props.value).toBe("");
      terminalDrafts.clearAll();
      expect(terminalDrafts.get(target, "terminal")).toBe("");

      // Up in the empty box recalls the send; typing over it stops the recall.
      expect(historyKeys().props.enabled).toBe(true);
      act(() => (historyKeys().props.onKey as (direction: string) => void)("previous"));
      expect(byTestID(renderer, "terminal-message-box").props.value).toBe("half-written prompt");
      expect(historyKeys().props.enabled).toBe(true);
      act(() => (historyKeys().props.onKey as (direction: string) => void)("next"));
      expect(byTestID(renderer, "terminal-message-box").props.value).toBe("");
      act(() => byTestID(renderer, "terminal-message-box").props.onChangeText("new"));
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
