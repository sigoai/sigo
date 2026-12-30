import type { TerminalGrid } from "@sigo/terminals/contract";
import { ImageManipulator } from "expo-image-manipulator";
import { act, type ReactNode } from "react";
import { type TestInstance } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InputRejected, openTerminalChannel } from "./terminal-channel.ts";
import { terminalDraftTargetFromLink } from "./terminal-drafts.ts";
import { terminalMessageBoxes } from "./terminal-message-box-state.ts";
import { terminalPictures } from "./terminal-pictures.ts";

const mounts = vi.hoisted(() => ({ count: 0 }));
/** The native terminal view taking and giving back the system keyboard. */
const nativeInput = vi.hoisted(() => ({
  focus: vi.fn(async () => true),
  blur: vi.fn(async () => undefined),
}));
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
            focusObservedInput: nativeInput.focus,
            blurObservedInput: nativeInput.blur,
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
  harnessLink,
  type HarnessProps,
  layoutTerminal,
  openTerminal,
  openWith,
  resizeEvent,
  TerminalStream,
} from "./test/terminal-observer-harness.tsx";
import {
  TERMINAL_ENTER_KEY,
  TERMINAL_KEY_PAGES,
} from "./ui/patterns/terminal-key-bar/terminalKeys.ts";

const ascii = (text: string) => Array.from(new TextEncoder().encode(text));

describe("terminal input: the terminal takes keys, the message box opens above the key bar (decision 0200)", () => {
  const pane = (coreId = "core") => terminalDraftTargetFromLink(harnessLink(coreId));

  beforeEach(() => {
    for (const fn of Object.values(channel)) fn.mockReset();
    channel.input.mockResolvedValue(undefined);
    vi.mocked(openTerminalChannel).mockReset();
    writeTerminal.mockReset().mockResolvedValue(undefined);
    readParserGrid.mockReset().mockResolvedValue(null);
    nativeInput.focus.mockClear();
    nativeInput.blur.mockClear();
  });
  afterEach(() => act(() => keyboard.emit("keyboardDidHide")));

  /** Opens a terminal another device controls; every `take` hands control to this device, the one from opening too. */
  async function observe(props: Partial<HarnessProps> = {}) {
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
          messageBoxOpen={false}
          {...props}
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
    await flush();
    const openingTakes = channel.take.mock.calls.map(([grid]) => grid);
    channel.take.mockClear();
    /** Another device takes control. */
    const loseControl = async () => {
      act(() => stream.push(controlEvent("other", 3)));
      await flush();
    };
    const only = (type: string): TestInstance => {
      const matches = renderer.container.queryAll((node) => node.type === type);
      expect(matches).toHaveLength(1);
      return matches[0] as TestInstance;
    };
    const count = (type: string) =>
      renderer.container.queryAll((node) => node.type === type).length;
    const bar = () => only("TerminalKeyBar");
    const run = async (action: () => void) => {
      act(action);
      await flush();
      await flush();
    };
    const type = (text: string) =>
      run(() =>
        byTestID(renderer, "native-terminal").props.onInput({
          nativeEvent: { data: Buffer.from(text).toString("base64") },
        }),
      );
    const key = (id: string) =>
      run(() => {
        const found = [...TERMINAL_KEY_PAGES.flatMap((page) => page.keys), TERMINAL_ENTER_KEY].find(
          (candidate) => candidate.id === id,
        );
        bar().props.onKey(found);
      });
    const close = async () => {
      act(() => stream.end());
      await flush();
      act(() => renderer.unmount());
    };
    return {
      renderer,
      only,
      count,
      bar,
      run,
      type,
      key,
      close,
      loseControl,
      openingTakes,
      native: () => byTestID(renderer, "native-terminal"),
      box: () => only("TerminalMessageBox"),
      toggleBox: () => run(() => bar().props.onToggleMessageBox()),
    };
  }

  const sent = () => channel.input.mock.calls.map(([, bytes]) => Array.from(bytes as Uint8Array));

  it.each([{ tablet: false }, { tablet: true }])(
    "opens with the terminal taking keys, the message box closed and Enter in the bar (%o)",
    async (props) => {
      const { native, bar, count, close } = await observe(props);
      expect(count("TerminalMessageBox")).toBe(0);
      expect(native().props.readOnly).toBe(false);
      expect(bar().props).toMatchObject({
        enter: true,
        keyboardUp: false,
        messageBoxOpen: false,
        disabled: false,
      });
      await close();
    },
  );

  it("a drag scrolls the program also while the message box has the keyboard", async () => {
    const { native, toggleBox, run, close } = await observe();
    await toggleBox();
    channel.input.mockClear();
    const write = (text: string, scroll: boolean) =>
      run(() =>
        native().props.onInput({
          nativeEvent: { data: Buffer.from(text).toString("base64"), scroll },
        }),
      );
    await write("a", false);
    expect(sent()).toEqual([]);
    await write("\u001b[<64;1;1M", true);
    expect(sent()).toEqual([ascii("\u001b[<64;1;1M")]);
    await close();
  });

  it("offers the way back to the last line while scrolled up", async () => {
    const { native, count, run, close } = await observe();
    expect(count("JumpToLatest")).toBe(0);
    await run(() => native().props.onScrolledUp({ nativeEvent: { scrolledUp: true } }));
    expect(count("JumpToLatest")).toBe(1);
    await run(() => native().props.onScrolledUp({ nativeEvent: { scrolledUp: false } }));
    expect(count("JumpToLatest")).toBe(0);
    await close();
  });

  it("moves its last lines above the message box", async () => {
    const { renderer, native, toggleBox, run, close } = await observe();
    await toggleBox();
    // Six rows of 16 are 96 high; the box leaves 28 of the 128 points of the page.
    await run(() => native().props.onContentRows({ nativeEvent: { rows: 6 } }));
    await run(() =>
      byTestID(renderer, "terminal-overlay").props.onLayout({
        nativeEvent: { layout: { x: 0, y: 0, width: 192, height: 100 } },
      }),
    );
    expect(native().parent?.props.style).toMatchObject({ marginTop: -68 });
    await close();
  });

  it("keys go out at once after opening, and the first key takes control back from another device", async () => {
    const { type, close, loseControl, openingTakes } = await observe();
    expect(openingTakes).toEqual([{ cols: 20, rows: 8 }]);
    await type("a");
    expect(channel.take).not.toHaveBeenCalled();
    channel.input.mockClear();
    await loseControl();
    expect(channel.take).not.toHaveBeenCalled();
    await type("l");
    expect(channel.take).toHaveBeenCalledTimes(1);
    await type("\r");
    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([[0x6c], [0x0d]]);
    await close();
  });

  it("IME text neither takes control nor is sent until it is committed, and then goes as it is (SIGO-721)", async () => {
    const { native, type, close, loseControl } = await observe();
    await loseControl();
    // The native view keeps text being composed to itself: no input event fires.
    expect(native().props.readOnly).toBe(false);
    await flush();
    expect(channel.take).not.toHaveBeenCalled();
    expect(channel.input).not.toHaveBeenCalled();
    await type("你好");
    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([[0xe4, 0xbd, 0xa0, 0xe5, 0xa5, 0xbd]]);
    await close();
  });

  it("keeps the draft and leaves the terminal alone while the message box is open", async () => {
    const { native, bar, box, count, key, toggleBox, close } = await observe();
    await toggleBox();
    expect(box().props).toMatchObject({ value: "kept draft", placeholder: "Message or command" });
    expect(bar().props).toMatchObject({ messageBoxOpen: true, enter: false });
    expect(native().props.readOnly).toBe(true);

    await key("tab");
    expect(sent()).toEqual([[0x09]]);
    act(() => box().props.onChangeText("half a thought"));

    await toggleBox();
    expect(count("TerminalMessageBox")).toBe(0);
    await toggleBox();
    expect(box().props.value).toBe("half a thought");
    await close();
  });

  it("writing a draft does not take control; Send does, and an empty draft presses Enter", async () => {
    const { box, count, run, toggleBox, close, loseControl } = await observe({
      messageBoxOpen: true,
      initialDraft: "",
    });
    await loseControl();
    act(() => box().props.onChangeText("run the tests"));
    await flush();
    expect(channel.take).not.toHaveBeenCalled();

    await run(() => box().props.onSend());
    expect(channel.take).toHaveBeenCalledTimes(1);
    expect(channel.input).toHaveBeenLastCalledWith(2, [Uint8Array.from(ascii("run the tests\r"))]);
    // Sent: the message box has done its work, and the keyboard goes with it.
    expect(count("TerminalMessageBox")).toBe(0);
    expect(nativeInput.blur).toHaveBeenCalledTimes(1);

    await toggleBox();
    expect(box().props.value).toBe("");
    await run(() => box().props.onSend());
    expect(channel.input).toHaveBeenLastCalledWith(2, [Uint8Array.of(0x0d)]);
    expect(count("TerminalMessageBox")).toBe(0);
    await close();
  });

  it("the keyboard button raises and closes the keyboard of whoever has it", async () => {
    const { bar, run, close } = await observe();
    await run(() => bar().props.onToggleKeyboard());
    expect(nativeInput.focus).toHaveBeenCalledTimes(1);

    act(() => keyboard.emit("keyboardWillShow"));
    expect(bar().props).toMatchObject({ keyboardUp: true, enter: false });
    await run(() => bar().props.onToggleKeyboard());
    expect(nativeInput.blur).toHaveBeenCalledTimes(1);

    act(() => keyboard.emit("keyboardWillHide"));
    expect(bar().props).toMatchObject({ keyboardUp: false, enter: true });
    await close();
  });

  it("opening and closing the message box both put the keyboard away", async () => {
    const { toggleBox, close } = await observe();
    act(() => keyboard.emit("keyboardWillShow"));
    await toggleBox();
    expect(nativeInput.blur).toHaveBeenCalledTimes(1);
    await toggleBox();
    expect(nativeInput.blur).toHaveBeenCalledTimes(2);
    expect(nativeInput.focus).not.toHaveBeenCalled();
    await close();
  });

  it("the message box lies over the terminal and leaves its size alone", async () => {
    const { renderer, native, toggleBox, close } = await observe();
    const before = native().props.style;
    await toggleBox();
    expect(byTestID(renderer, "terminal-overlay").props.style[0]).toMatchObject({
      position: "absolute",
      bottom: 0,
    });
    expect(native().props.style).toEqual(before);
    expect(channel.resize).not.toHaveBeenCalled();
    await close();
  });

  it("a locked Ctrl or Alt applies to the next key, from the keyboard, the bar or the arrow pad", async () => {
    const { bar, native, only, count, run, type, key, close } = await observe();
    await key("control");
    expect(bar().props.modifiers).toEqual({ ctrl: true, alt: false });
    expect(channel.input).not.toHaveBeenCalled();
    // The native view types the chord and reports that the lock is spent.
    expect(native().props.modifiers).toEqual({ ctrl: true, alt: false });
    await type("\u0003");
    await run(() => native().props.onModifiersUsed());
    expect(bar().props.modifiers).toEqual({ ctrl: false, alt: false });
    await type("c");

    await key("alternate");
    await key("tab");

    await key("control");
    await run(() => bar().props.onArrows(200));
    expect(bar().props.arrowsOpen).toBe(true);
    await run(() => only("TerminalArrowPad").props.onArrow("left"));
    // The pad stays for the next arrow, without the modifier.
    await run(() => only("TerminalArrowPad").props.onArrow("left"));
    expect(sent()).toEqual([[0x03], ascii("c"), [0x1b, 0x09], ascii("\x1b[1;5D"), ascii("\x1b[D")]);
    await run(() => only("TerminalArrowPad").props.onClose());
    expect(count("TerminalArrowPad")).toBe(0);
    await close();
  });

  it("nothing but the user opens or closes the message box, and each pane remembers it", async () => {
    const first = await observe();
    act(() =>
      first.native().props.onTerminalModes({
        nativeEvent: {
          alternateScreen: true,
          bracketedPaste: true,
          applicationCursorKeys: true,
          kittyKeyboardFlags: 0,
        },
      }),
    );
    expect(first.count("TerminalMessageBox")).toBe(0);
    await first.toggleBox();
    await first.close();
    expect(terminalMessageBoxes.isOpen(pane())).toBe(true);
    expect(terminalMessageBoxes.isOpen(pane("core-2"))).toBe(false);
  });

  it("keeps a rejected draft in the message box with Retry", async () => {
    const { renderer, box, count, run, close } = await observe({
      messageBoxOpen: true,
      initialDraft: "make test",
    });
    channel.input.mockRejectedValueOnce(new InputRejected("stale_epoch"));
    await run(() => box().props.onSend());
    expect(box().props.value).toBe("make test");
    expect(byTestID(renderer, "terminal-draft-rejected")).toBeDefined();

    const [retry] = renderer.container.queryAll(
      (node) => node.props.onPress !== undefined && node.children.includes("Retry"),
    );
    await run(() => (retry?.props.onPress as () => void)());
    expect(channel.input).toHaveBeenLastCalledWith(2, [Uint8Array.from(ascii("make test\r"))]);
    expect(count("TerminalMessageBox")).toBe(0);
    await close();
  });

  it("Type without Enter puts the draft into the terminal and closes the message box", async () => {
    const { box, count, run, toggleBox, close } = await observe({
      messageBoxOpen: true,
      initialDraft: "git commit -m",
    });
    channel.input.mockRejectedValueOnce(new InputRejected("stale_epoch"));
    await run(() => box().props.onSend(false));
    // Not delivered: the draft stays in view, and Retry still leaves the Enter out.
    expect(box().props.value).toBe("git commit -m");
    await run(() => box().props.onSend(false));
    expect(channel.input).toHaveBeenLastCalledWith(2, [Uint8Array.from(ascii("git commit -m"))]);
    expect(count("TerminalMessageBox")).toBe(0);

    // With nothing written there is nothing to type.
    channel.input.mockClear();
    await toggleBox();
    await run(() => box().props.onSend(false));
    expect(channel.input).not.toHaveBeenCalled();
    expect(count("TerminalMessageBox")).toBe(0);
    await close();
  });

  describe("pictures", () => {
    const picture = { uri: "file:///a.jpg", type: "image/jpeg", data: "AAEC" } as const;
    beforeEach(() => {
      channel.pasteImage.mockResolvedValue("done");
      terminalPictures.forget(pane());
      return () => terminalPictures.forget(pane());
    });
    const modes = (native: TestInstance, bracketedPaste: boolean) =>
      act(() =>
        native.props.onTerminalModes({
          nativeEvent: {
            alternateScreen: false,
            bracketedPaste,
            applicationCursorKeys: false,
            kittyKeyboardFlags: 0,
          },
        }),
      );

    it("wait in the message box, also while it is closed, and go before the text when it is sent", async () => {
      const { box, native, only, run, toggleBox, close } = await observe({
        messageBoxOpen: true,
        initialDraft: "what is this?",
      });
      const paste = only("TerminalSystemPaste").props.onStart();
      act(() => {
        paste.complete({ kind: "image", type: "image/png", data: "AAEC" });
      });
      terminalPictures.add(pane(), picture);
      await flush();
      expect(box().props.pictures).toHaveLength(2);
      expect(channel.take).not.toHaveBeenCalled();
      await toggleBox();
      await toggleBox();
      expect(box().props.pictures).toHaveLength(2);

      void modes(native(), true);
      const order: string[] = [];
      channel.pasteImage.mockImplementation(async (_epoch, image) => {
        order.push(`${image.type} bracketed=${String(image.bracketed)}`);
        return "done";
      });
      channel.input.mockImplementation(async (_epoch, bytes) => {
        const parts = Array.isArray(bytes) ? (bytes as Uint8Array[]) : [bytes as Uint8Array];
        order.push(parts.map((part) => new TextDecoder().decode(part)).join(""));
      });
      await run(() => box().props.onSend(true));
      expect(order).toEqual([
        "image/png bracketed=true",
        " ",
        "image/jpeg bracketed=true",
        " ",
        "what is this?\r",
      ]);
      expect(terminalPictures.get(pane())).toEqual([]);
      await close();
    });

    it("a large pasted one is made smaller before it waits", async () => {
      const { box, only, close } = await observe({ messageBoxOpen: true });
      vi.mocked(ImageManipulator.manipulate).mockReturnValue({
        renderAsync: async () => ({
          saveAsync: async () => ({ uri: "file:///small.jpg", base64: "AAEC" }),
        }),
      } as never);
      const paste = only("TerminalSystemPaste").props.onStart();
      act(() => {
        paste.complete({ kind: "image", type: "image/png", data: "A".repeat(2 * 1024 * 1024) });
      });
      await flush();
      expect(box().props.pictures).toMatchObject([
        { uri: "file:///small.jpg", type: "image/jpeg", data: "AAEC" },
      ]);
      await close();
    });

    it("can be removed", async () => {
      terminalPictures.add(pane(), picture);
      const { box, close } = await observe({ messageBoxOpen: true });
      const [first] = box().props.pictures as { id: string }[];
      act(() => box().props.onRemovePicture(first?.id));
      expect(box().props.pictures).toEqual([]);
      await close();
    });

    it("one that fails keeps itself, the text and the message box; one that arrived is not sent again", async () => {
      terminalPictures.add(pane(), picture);
      terminalPictures.add(pane(), { ...picture, type: "image/png" });
      const { renderer, box, count, run, close } = await observe({
        messageBoxOpen: true,
        initialDraft: "compare",
      });
      channel.pasteImage.mockResolvedValueOnce("done").mockResolvedValueOnce("failed");
      await run(() => box().props.onSend(true));
      expect((box().props.pictures as { type: string }[]).map(({ type }) => type)).toEqual([
        "image/png",
      ]);
      expect(box().props.value).toBe("compare");
      expect(
        renderer.container.queryAll((node) => node.props.testID === "terminal-operation-error")[0]
          ?.children,
      ).toEqual(["Could not finish uploading the picture. Send again."]);

      channel.pasteImage.mockClear();
      await run(() => box().props.onSend(true));
      expect(channel.pasteImage.mock.calls.map(([, image]) => image.type)).toEqual(["image/png"]);
      expect(count("TerminalMessageBox")).toBe(0);
      await close();
    });

    it("go alone too, and Type without Enter leaves the Enter out", async () => {
      terminalPictures.add(pane(), picture);
      const { box, run, close } = await observe({ messageBoxOpen: true, initialDraft: "" });
      await run(() => box().props.onSend(false));
      expect(channel.pasteImage).toHaveBeenCalledTimes(1);
      expect(sent()).toEqual([[0x20]]);
      await close();
    });
  });

  it("a covered page takes no keys", async () => {
    const { native, type, close, openingTakes } = await observe({ visible: false });
    expect(openingTakes).toEqual([]);
    expect(native().props.readOnly).toBe(true);
    await type("x");
    expect(channel.input).not.toHaveBeenCalled();
    await close();
  });
});
