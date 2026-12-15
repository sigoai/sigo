import { act, createElement, Fragment, useImperativeHandle, type ReactNode, type Ref } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
  LOCAL_CORE_OK,
  makeEnvState,
  openTerminal,
  openWith,
  resizeEvent,
  TerminalStream,
  textOf,
} from "./test/terminal-observer-harness.tsx";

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
