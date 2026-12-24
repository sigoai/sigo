import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useRef } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { startShortcuts, useShortcut } from "../../keyboard/shortcuts.ts";
import { useKeyboardIn } from "./use-keyboard-in.ts";

beforeEach(() => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36",
  );
  return startShortcuts();
});

function Page({ onPlace }: { onPlace: () => void }) {
  const sheet = useRef<HTMLElement>(null);
  const hasKeyboard = useKeyboardIn(sheet);
  useShortcut("open-scratch-as-pane", onPlace, { availableNow: hasKeyboard });
  return (
    <>
      <textarea aria-label="Message" />
      <textarea aria-label="Pane" data-terminal-input-active="" />
      <section ref={sheet}>
        <textarea aria-label="Scratch" data-terminal-input-active="" />
      </section>
      <div role="dialog" aria-label="Command palette">
        <input aria-label="Search" />
      </div>
    </>
  );
}

test("Cmd+Enter is for Scratch only while it has the keyboard, not for Chat or a pane", () => {
  const onPlace = vi.fn();
  render(<Page onPlace={onPlace} />);
  /** Whether the page took the key from the field. */
  const taken = (name: string) => {
    const field = screen.getByRole("textbox", { name });
    field.focus();
    const passed = fireEvent.keyDown(field, { key: "Enter", code: "Enter", metaKey: true });
    fireEvent.keyUp(field, { key: "Enter", code: "Enter", metaKey: true });
    return !passed;
  };
  expect(taken("Message")).toBe(false);
  expect(taken("Pane")).toBe(false);
  expect(onPlace).not.toHaveBeenCalled();
  expect(taken("Scratch")).toBe(true);
  expect(onPlace).toHaveBeenCalledOnce();
});

test("the palette keeps the command for the Scratch that had the keyboard before it", () => {
  render(
    <>
      <button type="button">Elsewhere</button>
      <section aria-label="Scratch">
        <button type="button">In Scratch</button>
      </section>
      <div role="dialog">
        <button type="button">In the palette</button>
      </div>
    </>,
  );
  const sheet = { current: screen.getByRole("region", { name: "Scratch" }) };
  const { result } = renderHook(() => useKeyboardIn(sheet));
  const focus = (name: string) => screen.getByRole("button", { name }).focus();
  focus("In the palette");
  expect(result.current()).toBe(false);
  focus("In Scratch");
  expect(result.current()).toBe(true);
  focus("In the palette");
  expect(result.current()).toBe(true);
  focus("Elsewhere");
  expect(result.current()).toBe(false);
});
