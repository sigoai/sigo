import type { ConversationState } from "@sigo/conversations/client";
import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { PaneChatBody } from "./pane-chat.tsx";

function renderBody(state: ConversationState, onTerminal = vi.fn()) {
  render(<PaneChatBody state={state} agent="claude" onTerminal={onTerminal} />);
  return onTerminal;
}

describe("PaneChatBody", () => {
  test("shows the conversation entries read-only, without a composer", () => {
    renderBody({
      status: "open",
      conversationId: "c1",
      entries: [
        { id: "u1", kind: "user", text: "Add a retry" },
        { id: "a1", kind: "assistant", text: "Done, with backoff." },
      ],
    });
    expect(screen.getByText("Add a retry")).toBeTruthy();
    expect(screen.getByText("Done, with backoff.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("explains why Chat is unavailable and offers the terminal", () => {
    const onTerminal = renderBody({ status: "unavailable", reason: "no_session_for_pid" });
    expect(screen.getByText(/has not started a conversation/i)).toBeTruthy();
    screen.getByRole("button", { name: /open in terminal/i }).click();
    expect(onTerminal).toHaveBeenCalledOnce();
  });

  test("shows a loading state while the conversation opens", () => {
    renderBody({ status: "loading" });
    expect(screen.getByText(/loading/i)).toBeTruthy();
  });
});
