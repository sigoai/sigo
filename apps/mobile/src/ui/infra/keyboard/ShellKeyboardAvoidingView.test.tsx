import { act, type ReactElement } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import {
  ShellKeyboardAvoidingView,
  useOwnKeyboardAvoidance,
} from "./ShellKeyboardAvoidingView.tsx";

vi.mock("react-native", () => ({ KeyboardAvoidingView: "KeyboardAvoidingView", View: "View" }));

function render(node: ReactElement): Root {
  const renderer = createRoot();
  act(() => renderer.render(node));
  return renderer;
}

function shell(renderer: Root): TestInstance {
  const [match] = renderer.container.queryAll((element) => element.type === "KeyboardAvoidingView");
  if (!match) throw new Error("no KeyboardAvoidingView");
  return match;
}

function OwnsKeyboard() {
  useOwnKeyboardAvoidance();
  return null;
}

describe("ShellKeyboardAvoidingView", () => {
  it("pads pages above the keyboard until one claims it, and again once that page goes", () => {
    const page = (owner: boolean) => (
      <ShellKeyboardAvoidingView keyboardVerticalOffset={44}>
        {owner && <OwnsKeyboard />}
      </ShellKeyboardAvoidingView>
    );
    const renderer = render(page(false));
    expect(shell(renderer).props).toMatchObject({
      behavior: "padding",
      enabled: true,
      keyboardVerticalOffset: 44,
    });
    act(() => renderer.render(page(true)));
    expect(shell(renderer).props.enabled).toBe(false);
    act(() => renderer.render(page(false)));
    expect(shell(renderer).props.enabled).toBe(true);
  });

  it("lets a page claim the keyboard outside any shell", () => {
    expect(() => render(<OwnsKeyboard />)).not.toThrow();
  });
});
