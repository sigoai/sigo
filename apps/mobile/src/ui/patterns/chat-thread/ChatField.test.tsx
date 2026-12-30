import { act, type ComponentProps } from "react";
import type { TestInstance } from "test-renderer";
import { expect, it, vi } from "vitest";

import { byTestID, render, shows, textOf } from "../../../test/chat-harness.ts";
import { ChatField, ChatFieldAttach, ChatFieldMic } from "./ChatField.tsx";

vi.mock("../action-menu/ActionMenu.tsx", () => ({ ActionMenu: "ActionMenu" }));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../../../test/reanimated.ts")).createReanimatedMock(),
);

type Layout = { nativeEvent: { layout: Record<string, number> } };
const layout = (node: TestInstance, values: Record<string, number>) =>
  act(() => (node.props.onLayout as (event: Layout) => void)({ nativeEvent: { layout: values } }));

function field(props: Partial<ComponentProps<typeof ChatField>> = {}) {
  const renderer = render(
    <ChatField
      value=""
      onChangeText={vi.fn()}
      placeholder="Message Codex"
      onSend={vi.fn()}
      canSend={false}
      {...props}
    />,
  );
  const box = byTestID(renderer, "chat-field-draft-layout");
  const measured = (node: TestInstance) =>
    node.children.find(
      (child) => typeof child !== "string" && child.props.onLayout,
    ) as TestInstance;
  return {
    renderer,
    /** Lays the field out: a 358pt row with a 290pt slot between the controls, 22pt lines. */
    measure(draftWidth: number, wrappedHeight: number, lineHeight = 22) {
      const [line, draft, wrapped] = renderer.container.queryAll(
        ({ type, props: { onLayout } }) => type === "Text" && onLayout !== undefined,
      ) as [TestInstance, TestInstance, TestInstance];
      const row = measured(box);
      layout(row, { width: 358 });
      const slot = measured(row);
      layout(slot, { x: 14, width: 290 });
      layout(line, { height: lineHeight });
      layout(draft, { width: draftWidth });
      layout(wrapped, { height: wrappedHeight });
      return slot;
    },
    height: () => (box.props.style as { read: () => { height: number } }).read().height,
    input: () => byTestID(renderer, "chat-field-input").props,
  };
}

it("keeps one line in the row between the controls", () => {
  const { measure, height } = field({ value: "Short", canSend: true });
  expect(measure(40, 22).props.style).toEqual({ flex: 1, height: 50 });
  expect(height()).toBe(50);
  // The largest text sizes: the row holds the whole line.
  measure(40, 60, 60);
  expect(height()).toBe(74);
});

it("lifts a draft wider than its slot above the controls, at the card's full width", () => {
  const { measure, height, input } = field({ value: "a line that outgrows its slot" });
  // 300pt outgrows the 282pt left in the slot; wrapped at the full width it takes two lines.
  expect(measure(300, 44).props.style).toEqual({ flex: 0, width: 0, height: 50 });
  // The row, 4 above the text, two lines, and 7 above and below them.
  expect(height()).toBe(50 + 4 + 44 + 14);
  expect(input().scrollEnabled).toBe(false);
});

it("grows to four lines and scrolls past them", () => {
  const { measure, height, input } = field({ value: "1\n2\n3\n4\n5\n6" });
  measure(10, 132);
  expect(height()).toBe(50 + 4 + 88 + 14);
  expect(input().scrollEnabled).toBe(true);
});

it("keeps a secret out of everything that draws it", () => {
  const { renderer, input } = field({ value: "hunter2", secret: true, canSend: true });
  expect(input()).toMatchObject({
    secureTextEntry: true,
    autoCorrect: false,
    autoComplete: "off",
    textContentType: "none",
  });
  expect(input().multiline).toBeUndefined();
  expect(textOf(renderer.container)).not.toContain("hunter2");
});

it("has Stop in Send's place while given", () => {
  const onStop = vi.fn();
  const { renderer } = field({ onStop });
  expect(shows(renderer, "chat-field-send")).toBe(false);
  act(() => byTestID(renderer, "chat-field-stop").props.onPress());
  expect(onStop).toHaveBeenCalledOnce();
});

it("has the microphone in Send's place until something is written", () => {
  const onPress = vi.fn();
  const whenEmpty = <ChatFieldMic recording={false} onPress={onPress} />;
  const { renderer } = field({ whenEmpty });
  expect(shows(renderer, "chat-field-send")).toBe(false);
  act(() => byTestID(renderer, "chat-field-mic").props.onPress());
  expect(onPress).toHaveBeenCalledOnce();
  for (const props of [{ value: "Hello", canSend: true }, { ticked: 2 }, { waiting: "Sending" }]) {
    const written = field({ whenEmpty, ...props }).renderer;
    expect(shows(written, "chat-field-mic")).toBe(false);
    expect(shows(written, "chat-field-send")).toBe(true);
  }
});

it("offers files in the menu of the plus only where a message takes them", () => {
  const onAdd = vi.fn();
  const keys = (files: boolean) =>
    (
      byTestID(render(<ChatFieldAttach files={files} onAdd={onAdd} />), "chat-field-attach").props
        .actions as readonly { readonly key: string }[]
    ).map(({ key }) => key);
  expect(keys(false)).toEqual(["library", "camera", "paste"]);
  expect(keys(true)).toEqual(["library", "camera", "paste", "file"]);
});
