import { act } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { TerminalMessageBox, type TerminalMessageBoxProps } from "./TerminalMessageBox.tsx";

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Image: "Image",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("../action-menu/ActionMenu.tsx", () => ({ ActionMenu: "ActionMenu" }));
vi.mock("../context-menu/ContextMenu.tsx", () => ({ ContextMenu: "ContextMenu" }));
vi.mock("../../../platform/theme/palette.ts", () => ({ textSelectionColors: () => ({}) }));
vi.mock("../../../platform/theme/themeState.ts", () => ({ useMobilePlatform: () => "ios" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => new Proxy({}, { get: () => "#000" }),
}));

function renderBox(props: Partial<TerminalMessageBoxProps> = {}) {
  const onSend = vi.fn();
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() =>
    renderer.render(
      <TerminalMessageBox
        value=""
        onChangeText={vi.fn()}
        placeholder="Message or command"
        onSend={onSend}
        onAttach={vi.fn()}
        onRemovePicture={vi.fn()}
        ready
        sendLabel="Send"
        {...props}
      />,
    ),
  );
  const find = (id: string): TestInstance | undefined =>
    renderer.container.queryAll((node) => node.props.testID === `terminal-message-box-${id}`)[0];
  return { onSend, find };
}

describe("TerminalMessageBox", () => {
  it("sends an empty draft too, and never from the Return key", () => {
    const { onSend, find } = renderBox();
    act(() => find("send")?.props.onPress());
    expect(onSend).toHaveBeenCalledExactlyOnceWith(true);
    const input = find("input")?.props;
    expect(input).toMatchObject({ multiline: true, autoCorrect: true, autoCapitalize: "none" });
    expect(input?.onSubmitEditing).toBeUndefined();
    expect(input?.returnKeyType).toBeUndefined();
  });

  it.each([{ ready: false }, { sending: true }])("blocks Send while %o", (props) => {
    const send = renderBox(props).find("send")?.props;
    expect(send?.accessibilityState).toMatchObject({ disabled: true });
    expect(send?.onPress).toBeUndefined();
  });

  it("a long press on Send offers to leave the Enter out", () => {
    const { onSend, find } = renderBox({ value: "git commit -m" });
    const send = find("send")?.props;
    expect((send?.actions as { label: string }[]).map(({ label }) => label)).toEqual([
      "Send with Enter",
      "Type without Enter",
    ]);
    act(() => send?.onAction("type"));
    act(() => send?.onAction("send"));
    expect(onSend.mock.calls).toEqual([[false], [true]]);
  });

  it("offers the camera and the photo library", () => {
    const onAttach = vi.fn();
    const menu = renderBox({ onAttach }).find("attach")?.props;
    expect((menu?.actions as { key: string }[]).map(({ key }) => key)).toEqual([
      "camera",
      "library",
    ]);
    act(() => menu?.onAction("camera"));
    expect(onAttach).toHaveBeenCalledExactlyOnceWith("camera");
  });

  it("shows waiting pictures, each with its own way out", () => {
    const onRemovePicture = vi.fn();
    const pictures = [
      { id: "1", uri: "file:///a.jpg" },
      { id: "2", uri: "file:///b.jpg" },
    ];
    const { find } = renderBox({ pictures, onRemovePicture });
    expect(find("remove-2")?.props.accessibilityLabel).toBe("Remove picture 2");
    act(() => find("remove-2")?.props.onPress());
    expect(onRemovePicture).toHaveBeenCalledExactlyOnceWith("2");
    expect(renderBox({ pictures, sending: true }).find("remove-1")).toBeUndefined();
  });

  it("while dictating, says how far it is, locks the draft and still sends", () => {
    const onToggle = vi.fn();
    const preparing = renderBox({ dictation: { state: "preparing", onToggle } });
    expect(preparing.find("preparing")?.children).toEqual(["Getting ready\u2026"]);
    expect(preparing.find("status")).toBeUndefined();
    const downloading = renderBox({
      dictation: { state: "preparing", download: { language: "French", percent: 13 }, onToggle },
    });
    expect(downloading.find("preparing")?.children).toEqual([
      "Downloading French speech\u2026 13%",
    ]);

    const { find, onSend } = renderBox({
      value: "so far",
      dictation: { state: "listening", onToggle },
    });
    expect(find("status")?.children).toEqual(["Listening\u2026"]);
    expect(find("input")?.props).toMatchObject({ value: "so far", editable: false });
    expect(find("dictate")?.props.accessibilityLabel).toBe("Stop dictating");
    act(() => find("dictate")?.props.onPress());
    expect(onToggle).toHaveBeenCalledOnce();
    act(() => find("send")?.props.onPress());
    expect(onSend).toHaveBeenCalledExactlyOnceWith(true);
    expect(renderBox().find("dictate")).toBeUndefined();
  });

  it("readOnly leaves only the draft", () => {
    const { find } = renderBox({
      value: "not sent",
      readOnly: true,
      dictation: { state: "idle", onToggle: vi.fn() },
    });
    expect(find("input")?.props).toMatchObject({ value: "not sent", editable: false });
    for (const tool of ["attach", "dictate", "send"]) expect(find(tool)).toBeUndefined();
  });
});
