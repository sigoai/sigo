import type { ConversationState } from "@sigo/conversations/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { PaneChatBody } from "./pane-chat.tsx";

vi.mock("../desktop/use-desktop-bridge.ts", () => ({
  useDesktopBridge: () => undefined,
}));

function renderBody(state: ConversationState, onTerminal = vi.fn(), onRetry = vi.fn()) {
  render(
    <PaneChatBody
      state={state}
      request={{ request: undefined, onKey: vi.fn() }}
      onTerminal={onTerminal}
      onRetry={onRetry}
    />,
  );
  return { onTerminal, onRetry };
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
    const { onTerminal } = renderBody({ status: "unavailable", reason: "unsupported_agent" });
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Chat isn't available for this terminal");
    expect(notice.textContent).toContain(
      "Chat is not available for this agent yet. The terminal view still works.",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open in terminal" }));
    expect(onTerminal).toHaveBeenCalledOnce();
  });

  test("shows a conversation-shaped skeleton while the conversation opens", () => {
    renderBody({ status: "loading" });
    expect(
      screen.getByRole("status", { name: "Loading conversation" }).getAttribute("aria-busy"),
    ).toBe("true");
  });

  test("says no conversation has started yet, without sending the user away", () => {
    renderBody({ status: "notStarted" });
    expect(screen.getByRole("status").textContent).toContain("No conversation yet");
    expect(screen.queryByRole("button", { name: "Open in terminal" })).toBeNull();
  });

  test("offers Try again after a load error, but not after the channel closed for good", () => {
    const { onRetry } = renderBody({ status: "error", code: "internal_error" });
    expect(screen.getByRole("status").textContent).toContain("Couldn't load this conversation");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
    cleanup();
    renderBody({ status: "closed", reason: "access_revoked" });
    expect(screen.getByRole("status").textContent).toContain("lost its connection");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("renders assistant Markdown at chat size, captions code with Copy, and never renders raw HTML or images", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderBody({
      status: "open",
      conversationId: "c1",
      entries: [
        {
          id: "a1",
          kind: "assistant",
          text: [
            "## What changed",
            "- **done**",
            "```ts\nconst x = 1;\n```",
            "<script>alert(1)</script>",
            "![leak](https://example.com/p.png?d=secret)",
          ].join("\n\n"),
        },
      ],
    });
    expect(screen.getByRole("heading", { level: 2, name: "What changed" })).toBeTruthy();
    expect(screen.getByText("done").tagName).toBe("STRONG");
    const figure = screen.getByRole("figure");
    expect(figure.querySelector("figcaption")?.textContent).toContain("ts");
    expect(figure.querySelector("pre")?.textContent).toBe("const x = 1;");
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("const x = 1;"));
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("leak")).toBeTruthy();
  });

  test("shows a compaction as a collapsed boundary that expands to the kept summary", () => {
    renderBody({
      status: "open",
      conversationId: "c1",
      entries: [{ id: "s1", kind: "compaction", text: "Kept **summary**" }],
    });
    const boundary = screen.getByRole("button", { name: "Context compacted" });
    expect(boundary.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "Summary kept after compaction" })).toBeNull();
    fireEvent.click(boundary);
    expect(boundary.getAttribute("aria-expanded")).toBe("true");
    const summary = screen.getByRole("region", { name: "Summary kept after compaction" });
    expect(summary.querySelector("strong")?.textContent).toBe("summary");
  });
});
