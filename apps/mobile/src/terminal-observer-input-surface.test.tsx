import { act, createElement, Fragment, useImperativeHandle, type ReactNode, type Ref } from "react";
import { type TestInstance } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InputRejected, openTerminalChannel } from "./terminal-channel.ts";
import { terminalDraftTargetFromLink } from "./terminal-drafts.ts";
import { terminalHistory } from "./terminal-history.ts";
import { terminalInputWays } from "./terminal-input-way.ts";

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
  type HarnessProps,
  layoutTerminal,
  openTerminal,
  openWith,
  resizeEvent,
  TerminalStream,
} from "./test/terminal-observer-harness.tsx";

describe("one input surface: message box and direct typing (SIGO-717)", () => {
  const pane = (coreId = "core") =>
    terminalDraftTargetFromLink({
      service: new URL("https://example.test"),
      environmentId: "env",
      reference: { environmentId: "env", coreId, terminalId: "t1" },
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
