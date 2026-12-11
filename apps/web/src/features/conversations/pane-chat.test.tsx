import type { ConversationState } from "@sigo/conversations/client";
import type { ConversationSendFailure } from "@sigo/conversations/contract";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { Toaster } from "../../ui/sonner.tsx";
import { PaneChatBody } from "./pane-chat.tsx";

vi.mock("../desktop/use-desktop-bridge.ts", () => ({
  useDesktopBridge: () => undefined,
}));

function renderBody(
  state: ConversationState,
  onTerminal = vi.fn(),
  onRetry = vi.fn(),
  send: (text: string) => Promise<"sent" | ConversationSendFailure> = vi.fn(
    async () => "sent" as const,
  ),
) {
  render(
    <PaneChatBody
      state={state}
      request={{ request: undefined, onKey: vi.fn() }}
      agent={{
        send,
        stop: vi.fn(),
        handsBack: false,
        uploadImage: vi.fn(),
        commands: vi.fn(async () => []),
        setConfig: vi.fn(),
        loadOlder: vi.fn(),
        tasksFolded: undefined,
        setTasksFolded: vi.fn(),
      }}
      onTerminal={onTerminal}
      onRetry={onRetry}
    />,
  );
  return { onTerminal, onRetry, send };
}

describe("PaneChatBody", () => {
  test("names the terminal's own agent in the composer", () => {
    render(
      <PaneChatBody
        state={{ status: "open", conversationId: "c1", entries: [] }}
        request={{ request: undefined, onKey: vi.fn() }}
        agent={{
          send: vi.fn(),
          stop: vi.fn(),
          handsBack: false,
          uploadImage: vi.fn(),
          commands: vi.fn(async () => []),
          setConfig: vi.fn(),
          loadOlder: vi.fn(),
          tasksFolded: undefined,
          setTasksFolded: vi.fn(),
        }}
        agentName="agy"
        onTerminal={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByRole("textbox", { name: "Message agy" })).toHaveAttribute(
      "placeholder",
      "Message agy; sending takes control",
    );
  });

  test("shows the conversation entries with a composer that types into the terminal", async () => {
    const { send } = renderBody({
      status: "open",
      conversationId: "c1",
      entries: [
        { id: "u1", kind: "user", text: "Add a retry" },
        { id: "a1", kind: "assistant", text: "Done, with backoff." },
      ],
    });
    expect(screen.getByText("Add a retry")).toBeTruthy();
    expect(screen.getByText("Done, with backoff.")).toBeTruthy();
    const box = screen.getByRole("textbox", { name: "Message claude" });
    fireEvent.change(box, { target: { value: "  ship it  " } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(send).toHaveBeenCalledWith("ship it");
    await waitFor(() => expect(box).toHaveValue(""));
  });

  test("puts a message that did not go out back into the composer", async () => {
    renderBody(
      { status: "open", conversationId: "c1", entries: [] },
      vi.fn(),
      vi.fn(),
      vi.fn(async () => "blocked" as const),
    );
    const box = screen.getByRole("textbox", { name: "Message claude" });
    fireEvent.change(box, { target: { value: "ship it" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(box).toHaveValue("ship it"));
  });

  test("greys out Attach image with the reason for an agent that takes no images, and uploads nothing pasted", async () => {
    const uploadImage = vi.fn();
    render(
      <PaneChatBody
        state={{ status: "open", conversationId: "c1", entries: [], images: false }}
        request={{ request: undefined, onKey: vi.fn() }}
        agent={{
          send: vi.fn(),
          stop: vi.fn(),
          handsBack: false,
          uploadImage,
          commands: vi.fn(async () => []),
          setConfig: vi.fn(),
          loadOlder: vi.fn(),
          tasksFolded: undefined,
          setTasksFolded: vi.fn(),
        }}
        onTerminal={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    const box = screen.getByRole("textbox", { name: "Message claude" });
    fireEvent.paste(box, {
      clipboardData: { files: [new File(["png"], "shot.png", { type: "image/png" })] },
    });
    await userEvent.setup().click(screen.getByRole("button", { name: "Add image or file" }));
    const item = screen.getByRole("menuitem", { name: /Attach image/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveTextContent("This agent doesn't take images in Chat.");
    expect(uploadImage).not.toHaveBeenCalled();
  });

  test("offers Stop only while the agent works, and offers the terminal when core saw no stop (SIGO-511)", async () => {
    const stop = vi.fn(async () => "not_stopped" as const);
    const onTerminal = vi.fn();
    const props = {
      state: { status: "open", conversationId: "c1", entries: [] } as const,
      request: { request: undefined, onKey: vi.fn() },
      agent: {
        send: vi.fn(),
        stop,
        handsBack: false,
        uploadImage: vi.fn(),
        commands: vi.fn(async () => []),
        setConfig: vi.fn(),
        loadOlder: vi.fn(),
        tasksFolded: undefined,
        setTasksFolded: vi.fn(),
      },
      onTerminal,
      onRetry: vi.fn(),
    };
    const { rerender } = render(
      <>
        <PaneChatBody {...props} />
        <Toaster containerAriaLabel="Notifications" />
      </>,
    );
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    rerender(
      <>
        <PaneChatBody {...props} activity={{ detail: "14 s" }} />
        <Toaster containerAriaLabel="Notifications" />
      </>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalledOnce();
    expect(
      await screen.findByText("Stop didn't take effect: the agent is still working."),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Open in terminal" }));
    expect(onTerminal).toHaveBeenCalled();
  });

  test.each([
    { agent: "Claude Code", handsBack: true, draft: "fix the build" },
    { agent: "Codex", handsBack: false, draft: "" },
  ])(
    "$agent: Stop before the answer puts the message back in the field only if the agent hands it back (decision 0119)",
    async ({ handsBack, draft }) => {
      render(
        <PaneChatBody
          state={{
            status: "open",
            conversationId: "c1",
            entries: [{ id: "u1", kind: "user", text: "fix the build" }],
          }}
          request={{ request: undefined, onKey: vi.fn() }}
          activity={{ detail: "1 s" }}
          agent={{
            send: vi.fn(),
            stop: vi.fn(async () => "stopped" as const),
            handsBack,
            uploadImage: vi.fn(),
            commands: vi.fn(async () => []),
            setConfig: vi.fn(),
            loadOlder: vi.fn(),
            tasksFolded: undefined,
            setTasksFolded: vi.fn(),
          }}
          onTerminal={vi.fn()}
          onRetry={vi.fn()}
        />,
      );
      await userEvent.setup().click(screen.getByRole("button", { name: "Stop" }));
      await vi.waitFor(() =>
        expect(screen.getByRole("textbox", { name: /^Message/ })).toHaveValue(draft),
      );
      const stream = screen.getByRole("region", { name: "Conversation" });
      expect(within(stream).queryAllByText("fix the build")).toHaveLength(handsBack ? 0 : 1);
    },
  );

  test("shows a bridge agent's settings in the composer and says why one did not change (decision 0109)", async () => {
    const setConfig = vi.fn(async () => "failed" as const);
    render(
      <>
        <PaneChatBody
          state={{
            status: "open",
            conversationId: "c1",
            entries: [],
            config: [
              {
                id: "mode",
                name: "Mode",
                value: "default",
                choices: [
                  { value: "default", name: "Default" },
                  { value: "plan", name: "Plan" },
                ],
              },
            ],
          }}
          request={{ request: undefined, onKey: vi.fn() }}
          agent={{
            send: vi.fn(),
            stop: vi.fn(),
            handsBack: false,
            uploadImage: vi.fn(),
            commands: vi.fn(async () => []),
            setConfig,
            loadOlder: vi.fn(),
            tasksFolded: undefined,
            setTasksFolded: vi.fn(),
          }}
          onTerminal={vi.fn()}
          onRetry={vi.fn()}
        />
        <Toaster containerAriaLabel="Notifications" />
      </>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Mode: Default" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Plan" }));
    expect(setConfig).toHaveBeenCalledExactlyOnceWith("mode", "plan");
    expect(await screen.findByText("The agent didn't take that setting.")).toBeVisible();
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

  test("says when the agent's version is unsupported or its transcript cannot be read (ADR-0012 fail safe)", () => {
    renderBody({ status: "unavailable", reason: "unsupported_agent_version" });
    expect(screen.getByRole("status").textContent).toContain(
      "This version of the agent is not supported by this version of Sigo. The terminal view still works.",
    );
    cleanup();
    renderBody({ status: "unavailable", reason: "unreadable_transcript" });
    expect(screen.getByRole("status").textContent).toContain(
      "This conversation's transcript could not be read. The terminal view still works.",
    );
    expect(screen.getByRole("button", { name: "Open in terminal" })).toBeTruthy();
  });

  test("shows a conversation-shaped skeleton while the conversation opens", () => {
    renderBody({ status: "loading" });
    expect(
      screen.getByRole("status", { name: "Loading conversation" }).getAttribute("aria-busy"),
    ).toBe("true");
  });

  test("says no conversation has started yet, without sending the user away", () => {
    renderBody({ status: "notStarted" });
    // The composer keeps its own (empty) status line for upload progress.
    expect(screen.getByText(/No conversation yet/).closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Open in terminal" })).toBeNull();
    // The first message starts the conversation, so the composer is there before any entry.
    expect(screen.getByRole("textbox", { name: "Message claude" })).toBeTruthy();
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

  test("opens a relative file link from a reply in the file peek, and leaves it as text without an opener", () => {
    const state: ConversationState = {
      status: "open",
      conversationId: "c1",
      entries: [{ id: "a1", kind: "assistant", text: "See [the view](apps/web/a.ts)." }],
    };
    const openFile = vi.fn();
    render(
      <PaneChatBody
        state={state}
        request={{ request: undefined, onKey: vi.fn() }}
        files={{ open: openFile, search: vi.fn(async () => []) }}
        agent={{
          send: vi.fn(async () => "sent" as const),
          stop: vi.fn(),
          handsBack: false,
          uploadImage: vi.fn(),
          commands: vi.fn(async () => []),
          setConfig: vi.fn(),
          loadOlder: vi.fn(),
          tasksFolded: undefined,
          setTasksFolded: vi.fn(),
        }}
        onTerminal={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("link", { name: "the view" }));
    expect(openFile).toHaveBeenCalledWith({ file: "apps/web/a.ts" });
    cleanup();
    renderBody(state);
    expect(screen.queryByRole("link", { name: "the view" })).toBeNull();
    expect(screen.getByText("the view")).toBeTruthy();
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
