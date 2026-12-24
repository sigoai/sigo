import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { ChatThread } from "./chat-thread.tsx";

describe("a request that arrives while the user writes", () => {
  const request = {
    question: "Delete the branch?",
    waitedSince: null,
    now: 0,
    options: [
      { key: "1", text: "Yes" },
      { key: "2", text: "No" },
    ],
  };
  const thread = (asking: boolean, onKey = vi.fn()) => (
    <ChatThread
      entries={[]}
      onSend={vi.fn()}
      onKey={onKey}
      onTerminal={vi.fn()}
      request={asking ? request : undefined}
    />
  );
  const field = () => screen.getByRole("textbox", { name: /^Message/ });

  test.each([
    ["has text", () => fireEvent.change(field(), { target: { value: "please do not" } })],
    ["is composing", () => fireEvent.compositionStart(field())],
    ["was typed in a moment ago", () => fireEvent.keyDown(field(), { key: "Backspace" })],
  ])("leaves the keyboard in a field that %s, and announces itself", (_state, write) => {
    const onKey = vi.fn();
    const { rerender } = render(thread(false, onKey));
    field().focus();
    write();
    rerender(thread(true, onKey));
    expect(field()).toHaveFocus();
    fireEvent.keyDown(field(), { key: "1" });
    expect(onKey).not.toHaveBeenCalled();
    expect(screen.getByText("Waiting for reply: Delete the branch?")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  test("takes the keyboard from an empty field nobody types in", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
    const { rerender } = render(thread(false));
    field().focus();
    fireEvent.compositionStart(field());
    fireEvent.compositionEnd(field());
    now.mockReturnValue(60_000);
    rerender(thread(true));
    expect(screen.getByRole("button", { name: /Yes/ })).toHaveFocus();
    now.mockRestore();
  });
});
