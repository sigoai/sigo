import type { ConversationSendOutcome, ConversationState } from "@sigo/conversations/client";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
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
  send: (
    text: string,
    options?: { readonly replaceDraft?: boolean | undefined },
  ) => Promise<ConversationSendOutcome> = vi.fn(async () => "sent" as const),
  snapshot: Pick<ComponentProps<typeof PaneChatBody>, "offlineEntries" | "connecting"> = {},
) {
  const setConfig = vi.fn(async () => "set" as const);
  render(
    <PaneChatBody
      {...snapshot}
      state={state}
      request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
      agent={{
        send,
        stop: vi.fn(),
        handsBack: false,
        uploadImage: vi.fn(),
        commands: vi.fn(async () => []),
        setConfig,
        loadOlder: vi.fn(),
        tasksFolded: undefined,
        setTasksFolded: vi.fn(),
      }}
      onTerminal={onTerminal}
      onRetry={onRetry}
    />,
  );
  return { onTerminal, onRetry, send, setConfig };
}

describe("PaneChatBody", () => {
  test("names the terminal's own agent in the composer", () => {
    render(
      <PaneChatBody
        state={{ status: "open", conversationId: "c1", entries: [] }}
        request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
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
        agentName="Antigravity"
        onTerminal={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByRole("textbox", { name: "Message Antigravity" })).toHaveAttribute(
      "placeholder",
      "Message Antigravity",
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

  test("offers Stop only while the agent works, and offers the terminal when core saw no stop (SIGO-511)", async () => {
    const stop = vi.fn(async () => "not_stopped" as const);
    const onTerminal = vi.fn();
    const props = {
      state: { status: "open", conversationId: "c1", entries: [] } as const,
      request: { request: undefined, onKey: vi.fn(), onAnswer: vi.fn() },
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
          request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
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

  test("shows an agent's settings in the composer and says why one did not change (decision 0114)", async () => {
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
          request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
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

  describe("agent settings (decision 0120)", () => {
    const model = (value: string) => [
      {
        id: "model",
        name: "Model",
        value,
        choices: [
          { value: "opus", name: "Opus" },
          { value: "sonnet", name: "Sonnet" },
        ],
      },
    ];
    const setup = () => {
      const setConfig = vi.fn(async () => "set" as const);
      const body = (value: string, activity?: { detail: string }) => (
        <PaneChatBody
          state={{ status: "open", conversationId: "c1", entries: [], config: model(value) }}
          request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
          activity={activity}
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
      );
      return { setConfig, body };
    };
    const choose = async (from: string, to: string) => {
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: `Model: ${from}` }));
      await user.click(screen.getByRole("menuitemradio", { name: to }));
    };

    test("offers settings before the first message", async () => {
      const { setConfig } = renderBody({
        status: "notStarted",
        config: [
          {
            id: "model",
            name: "Model",
            value: "Model",
            choices: [{ value: "gpt-sol", name: "Sol" }],
          },
        ],
      });
      await choose("Model", "Sol");
      expect(setConfig).toHaveBeenCalledExactlyOnceWith("model", "gpt-sol");
      expect(screen.getByRole("button", { name: "Model: Sol" })).toBeEnabled();
    });

    test("shows a choice at once and keeps it until the agent's record names a value", async () => {
      const { setConfig, body } = setup();
      const { rerender } = render(body("opus"));
      await choose("Opus", "Sonnet");
      expect(setConfig).toHaveBeenCalledExactlyOnceWith("model", "sonnet");
      // Sent and taken, but not recorded yet: the selector keeps the choice rather than going back.
      await waitFor(() => expect(setConfig).toHaveBeenCalledOnce());
      expect(screen.getByRole("button", { name: "Model: Sonnet" })).toBeEnabled();
      rerender(body("sonnet"));
      expect(screen.getByRole("button", { name: "Model: Sonnet" })).toBeInTheDocument();
      // A later switch in the terminal shows as the agent reports it.
      rerender(body("opus"));
      expect(screen.getByRole("button", { name: "Model: Opus" })).toBeInTheDocument();
    });

    test("an earlier settings reply cannot replace a choice still being sent", async () => {
      const { setConfig, body } = setup();
      let finish!: (value: "set") => void;
      setConfig.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      const { rerender } = render(body("Model"));
      await choose("Model", "Sonnet");
      rerender(body("opus"));
      expect(screen.getByRole("button", { name: "Model: Sonnet" })).toBeVisible();
      rerender(body("sonnet"));
      await act(async () => finish("set"));
      rerender(body("opus"));
      expect(screen.getByRole("button", { name: "Model: Opus" })).toBeVisible();
    });

    test("goes back to the agent's value when the agent did not take the command", async () => {
      const { setConfig, body } = setup();
      setConfig.mockResolvedValueOnce("forbidden" as never);
      render(body("opus"));
      await choose("Opus", "Sonnet");
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Model: Opus" })).toBeInTheDocument(),
      );
    });

    test("holds a choice made while the agent works and sends it once the agent is idle", async () => {
      const { setConfig, body } = setup();
      const { rerender } = render(body("opus", { detail: "1m 02s" }));
      await choose("Opus", "Sonnet");
      // The selector shows the choice at once; the agent hears of it only once its turn ends.
      expect(screen.getByRole("button", { name: "Model: Sonnet" })).toBeInTheDocument();
      expect(setConfig).not.toHaveBeenCalled();
      rerender(body("opus"));
      await waitFor(() => expect(setConfig).toHaveBeenCalledExactlyOnceWith("model", "sonnet"));
      expect(screen.getByRole("button", { name: "Model: Sonnet" })).toBeInTheDocument();
      rerender(body("opus"));
      expect(setConfig).toHaveBeenCalledOnce();
    });

    test("takes a held choice back when the agent's own value is chosen again, or the terminal switched", async () => {
      const { setConfig, body } = setup();
      const { rerender } = render(body("opus", { detail: "1m 02s" }));
      await choose("Opus", "Sonnet");
      await choose("Sonnet", "Opus");
      expect(screen.getByRole("button", { name: "Model: Opus" })).toBeInTheDocument();
      await choose("Opus", "Sonnet");
      // Switched in the terminal meanwhile: the held choice is dropped, not sent over it.
      rerender(body("sonnet", { detail: "1m 03s" }));
      rerender(body("sonnet"));
      await act(async () => undefined);
      expect(setConfig).not.toHaveBeenCalled();
    });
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
    expect(screen.getByRole("status", { name: "What should we work on?" })).toBeTruthy();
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

  describe("last known messages (SIGO-761)", () => {
    const cached = [
      { id: "u1", kind: "user", text: "Add a retry" },
      { id: "a1", kind: "assistant", text: "Done, **with backoff**." },
    ] as const;
    const notLive = "Showing last known messages. This snapshot is not live.";

    test("while connecting, keeps the loading skeleton instead of them (decision 0091)", () => {
      renderBody({ status: "loading" }, vi.fn(), vi.fn(), undefined, {
        offlineEntries: cached,
        connecting: true,
      });
      expect(screen.getByRole("status", { name: "Loading conversation" })).toBeTruthy();
      expect(screen.queryByText("Add a retry")).toBeNull();
      expect(screen.queryByText(notLive)).toBeNull();
    });

    test("when the conversation cannot be followed, shows them as the thread with a line saying they are not live", () => {
      const states: readonly ConversationState[] = [
        // Without a client (offline Computer) the state stays `loading` and nothing connects.
        { status: "loading" },
        { status: "closed" },
        { status: "unavailable", reason: "transcript_not_found" },
        { status: "error", code: "internal_error" },
      ];
      for (const state of states) {
        renderBody(state, vi.fn(), vi.fn(), undefined, { offlineEntries: cached });
        const list = screen.getByRole("region", { name: "Conversation" });
        expect(within(list).getByText("Add a retry")).toBeTruthy();
        expect(screen.getByRole("status").textContent).toBe(notLive);
        expect(screen.queryByRole("textbox")).toBeNull();
        cleanup();
      }
    });

    test("once the conversation opens, shows it live with the composer", () => {
      renderBody(
        {
          status: "open",
          conversationId: "c1",
          entries: [{ id: "a2", kind: "assistant", text: "Live reply" }],
        },
        vi.fn(),
        vi.fn(),
        undefined,
        { offlineEntries: cached },
      );
      expect(screen.getByText("Live reply")).toBeTruthy();
      expect(screen.queryByText("Add a retry")).toBeNull();
      expect(screen.queryByText(notLive)).toBeNull();
      expect(screen.getByRole("textbox", { name: "Message claude" })).toBeTruthy();
    });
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
    // Copied shows on the button itself, not in a toast (decision 0148).
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy());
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
        request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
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

  test("shows Needs-the-terminal top banner with reason and triggers detour on Open in terminal (SIGO-1035)", () => {
    const onTerminal = vi.fn();
    const onNeedsTerminalOpen = vi.fn();
    const baseAgent = {
      send: vi.fn(async () => "sent" as const),
      stop: vi.fn(),
      handsBack: false,
      uploadImage: vi.fn(),
      commands: vi.fn(async () => []),
      setConfig: vi.fn(),
      loadOlder: vi.fn(),
      tasksFolded: undefined,
      setTasksFolded: vi.fn(),
    };
    const { rerender } = render(
      <PaneChatBody
        state={{
          status: "open",
          conversationId: "c1",
          entries: [{ id: "u1", kind: "user", text: "keep history" }],
          needsTerminal: { reason: "update_prompt" },
        }}
        request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
        agent={baseAgent}
        onTerminal={onTerminal}
        onNeedsTerminalOpen={onNeedsTerminalOpen}
        onRetry={vi.fn()}
      />,
    );
    const banner = screen.getByRole("alert");
    expect(banner.getAttribute("data-slot")).toBe("chat-needs-terminal");
    expect(banner.getAttribute("data-reason")).toBe("update_prompt");
    expect(within(banner).getByText("Needs the terminal")).toBeTruthy();
    expect(within(banner).getByText(/update prompt/i)).toBeTruthy();
    expect(screen.getByText("keep history")).toBeTruthy();

    fireEvent.click(within(banner).getByRole("button", { name: "Open in terminal" }));
    expect(onNeedsTerminalOpen).toHaveBeenCalledOnce();
    expect(onTerminal).not.toHaveBeenCalled();

    // Also shows on notStarted (e.g. trust dialog before first prompt) and clears once resolved.
    rerender(
      <PaneChatBody
        state={{
          status: "notStarted",
          needsTerminal: { reason: "trust_dialog" },
        }}
        request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
        agent={baseAgent}
        onTerminal={onTerminal}
        onNeedsTerminalOpen={onNeedsTerminalOpen}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByRole("alert").getAttribute("data-reason")).toBe("trust_dialog");

    rerender(
      <PaneChatBody
        state={{ status: "open", conversationId: "c1", entries: [] }}
        request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
        agent={baseAgent}
        onTerminal={onTerminal}
        onNeedsTerminalOpen={onNeedsTerminalOpen}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("draft guard dialog shows terminal draft, replaces on confirm, and preserves composer draft on Open terminal (SIGO-1037)", async () => {
    const onTerminal = vi.fn();
    const send = vi.fn(
      async (
        _text: string,
        options?: { readonly replaceDraft?: boolean | undefined },
      ): Promise<ConversationSendOutcome> =>
        options?.replaceDraft
          ? "sent"
          : { ok: false, reason: "has_draft", draft: "half typed in terminal" },
    );
    renderBody({ status: "open", conversationId: "c1", entries: [] }, onTerminal, vi.fn(), send);
    const user = userEvent.setup();
    const box = screen.getByRole("textbox", { name: "Message claude" });

    // 1. Send hits has_draft -> dialog shows draft text; Open terminal restores composer text & switches view.
    await user.type(box, "from chat");
    await user.click(screen.getByRole("button", { name: "Send" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Terminal has unsent text")).toBeVisible();
    expect(within(dialog).getByText("half typed in terminal")).toBeVisible();

    await user.click(within(dialog).getByRole("button", { name: "Open terminal" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(box).toHaveValue("from chat"));
    await waitFor(() => expect(onTerminal).toHaveBeenCalledOnce());
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("from chat");

    // 2. Sending again and clicking Replace and send retries with { replaceDraft: true } and clears composer.
    await user.click(screen.getByRole("button", { name: "Send" }));
    const retryDialog = await screen.findByRole("alertdialog");
    await user.click(within(retryDialog).getByRole("button", { name: "Replace and send" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(send).toHaveBeenLastCalledWith("from chat", { replaceDraft: true });
    await waitFor(() => expect(box).toHaveValue(""));
  });

  test("Stop then resend on a handsBack agent does not open the draft confirmation dialog (SIGO-1037)", async () => {
    const send = vi.fn(async (): Promise<ConversationSendOutcome> => "sent");
    render(
      <PaneChatBody
        state={{
          status: "open",
          conversationId: "c1",
          entries: [{ id: "u1", kind: "user", text: "fix the build" }],
        }}
        request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
        activity={{ detail: "1 s" }}
        agent={{
          send,
          stop: vi.fn(async () => "stopped" as const),
          handsBack: true,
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
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Stop" }));
    const box = screen.getByRole("textbox", { name: /^Message/ });
    await waitFor(() => expect(box).toHaveValue("fix the build"));

    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("fix the build"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(box).toHaveValue(""));
  });

  test("renders Antigravity model and effort selectors, applies choices, and omits selectors when unreadable (SIGO-1038)", async () => {
    const setConfig = vi.fn(async () => "set" as const);
    const agent = {
      send: vi.fn(async () => "sent" as const),
      stop: vi.fn(),
      handsBack: false,
      uploadImage: vi.fn(),
      commands: vi.fn(async () => []),
      setConfig,
      loadOlder: vi.fn(),
      tasksFolded: undefined,
      setTasksFolded: vi.fn(),
    };
    const agyConfig = (modelValue: string, effortValue: string) => [
      {
        id: "model",
        name: "Model",
        category: "model",
        value: modelValue,
        note: "Antigravity also keeps this as its default for new sessions",
        more: { name: "More models in terminal", command: "model" },
        choices: [
          { value: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
          { value: "claude-sonnet-5-5-medium", name: "Claude Sonnet 5.5 (Medium)" },
        ],
      },
      {
        id: "effort",
        name: "Effort",
        category: "thought_level",
        value: effortValue,
        note: "For this session only",
        choices: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ],
      },
    ];

    const { rerender } = render(
      <PaneChatBody
        state={{
          status: "open",
          conversationId: "conv-agy-1",
          entries: [],
          config: agyConfig("gemini-4-neon-high", "high"),
        }}
        request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
        agent={agent}
        agentName="Antigravity"
        onTerminal={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Model: Gemini 4 Neon (High)" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Claude Sonnet 5.5 (Medium)" }));
    expect(setConfig).toHaveBeenCalledExactlyOnceWith("model", "claude-sonnet-5-5-medium");

    await user.click(screen.getByRole("button", { name: "Effort: High" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Low" }));
    expect(setConfig).toHaveBeenLastCalledWith("effort", "low");

    // Empty config (unreadable settings) omits the settings group cleanly.
    rerender(
      <PaneChatBody
        state={{ status: "open", conversationId: "conv-agy-1", entries: [], config: [] }}
        request={{ request: undefined, onKey: vi.fn(), onAnswer: vi.fn() }}
        agent={agent}
        agentName="Antigravity"
        onTerminal={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.queryByRole("group", { name: "Antigravity settings" })).toBeNull();
  });
});
