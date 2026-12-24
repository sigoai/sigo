import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { ChatThread } from "./chat-thread.tsx";

describe("a request that arrives while the keyboard is in the message field", () => {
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
    ["is empty", () => undefined],
    ["has text", () => fireEvent.change(field(), { target: { value: "please do not" } })],
    ["is composing", () => fireEvent.compositionStart(field())],
  ])("leaves the keyboard in a field that %s, and announces itself", (_state, write) => {
    const onKey = vi.fn();
    const { rerender } = render(thread(false, onKey));
    field().focus();
    write();
    rerender(thread(true, onKey));
    expect(field()).toHaveFocus();
    fireEvent.keyDown(field(), { key: "1" });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onKey).not.toHaveBeenCalled();
    expect(screen.getByText("Waiting for reply: Delete the branch?")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  test("is answered from the keyboard once the person moved to its options", async () => {
    const user = userEvent.setup();
    const onKey = vi.fn();
    const { rerender } = render(thread(false, onKey));
    field().focus();
    rerender(thread(true, onKey));
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: /Yes/ })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onKey).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onKey).toHaveBeenCalledExactlyOnceWith("2");
  });
});
