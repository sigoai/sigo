import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { ChatThread, type ChatEntry } from "./chat-thread.tsx";

const ENTRIES: readonly ChatEntry[] = [
  { kind: "separator", id: "s", label: "New conversation", time: "10:12" },
  { kind: "user", id: "u", text: "Wrap up SIGO-13" },
  { kind: "agent", id: "a", spans: ["Merged ", { code: "5a993123" }, "."] },
  {
    kind: "tools",
    id: "t",
    tools: [
      {
        id: "c",
        kind: "command",
        label: "pnpm check",
        summary: "412 passed",
        status: "done",
        block: { label: "Command output", lines: [{ parts: [{ text: "lint ✓" }] }] },
      },
      { id: "k", kind: "thinking", label: "Thinking" },
    ],
  },
  {
    kind: "checklist",
    id: "l",
    title: "Sub-tickets:",
    items: [{ id: "SIGO-19", label: "mobile forms" }],
  },
];

function renderThread(overrides: Partial<Parameters<typeof ChatThread>[0]> = {}) {
  const handlers = { onSend: vi.fn(), onKey: vi.fn(), onTerminal: vi.fn() };
  render(<ChatThread entries={ENTRIES} {...handlers} {...overrides} />);
  return handlers;
}

describe("ChatThread", () => {
  test("renders messages, separator, inline code, tool rows, and checklist; uses surface-card when not bare", () => {
    renderThread();
    const root = document.querySelector('[data-slot="chat-thread"]');
    expect(root).toHaveClass("bg-surface-card");
    expect(screen.getByRole("separator", { name: "New conversation" })).toHaveTextContent(
      "New conversation · 10:12",
    );
    expect(screen.getByText("Wrap up SIGO-13")).toHaveClass("rounded-bubble", "bg-fill-regular");
    const inlineCode = screen.getByText("5a993123");
    expect(inlineCode.tagName).toBe("CODE");
    expect(inlineCode).toHaveClass("rounded-inner", "bg-fill-regular", "text-accent");
    expect(screen.getByRole("listitem")).toHaveTextContent("SIGO-19mobile forms");
    expect(screen.queryByRole("region", { name: "Waiting for reply" })).toBeNull();
  });

  test("shows the live row, before the composer, only while there is activity", () => {
    renderThread({ activity: { detail: "1 m 02 s" } });
    const strip = screen.getByRole("region", { name: "Running" });
    expect(strip).toHaveTextContent("Thinking1 m 02 s");
    expect(
      strip.compareDocumentPosition(screen.getByRole("textbox", { name: "Message claude" })),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  test("while the agent works, its turn shows only its text and the live row ends the stream, opening to its calls (decision 0120)", () => {
    const agent = (task: string, status: "running" | "done") => ({
      type: "Explore",
      task,
      meta: "3 tools · 20s",
      status,
      tools: [],
    });
    renderThread({
      entries: [
        ...ENTRIES,
        { kind: "user", id: "u2", text: "Map the pane code" },
        { kind: "agent", id: "a2", spans: ["Reading the pane first."] },
        {
          kind: "tools",
          id: "t2",
          tools: [{ id: "c2", kind: "command", label: "pnpm lint", status: "done" }],
        },
        { kind: "subagent", id: "s1", agent: agent("Map the pane code", "running") },
        { kind: "subagent", id: "s2", agent: agent("Read the board", "done") },
      ],
      activity: { step: "Editing request-card.tsx", detail: "1m 02s" },
    });
    const stream = screen.getByRole("region", { name: "Conversation" });
    // This turn shows its text; its calls wait behind the live row.
    expect(within(stream).getByText("Reading the pane first.")).toBeInTheDocument();
    expect(within(stream).queryByText(/pnpm lint/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Subagent Explore, running" })).toBeNull();
    const live = within(stream).getByRole("region", { name: "Running" });
    expect(live.parentElement?.lastElementChild).toBe(live);
    const fold = within(live).getByRole("button", { expanded: false });
    expect(fold).toHaveTextContent("Editing request-card.tsx1m 02s · 1 agent");
    fireEvent.click(fold);
    expect(within(live).getByText(/pnpm lint/)).toBeInTheDocument();
    expect(
      within(live).getByRole("region", { name: "Subagent Explore, running" }),
    ).toBeInTheDocument();
  });

  test("shows a message sent while the agent works as queued until the transcript records it", async () => {
    const user = (id: string, text: string): ChatEntry => ({ kind: "user", id, text });
    const props = {
      onKey: vi.fn(),
      onTerminal: vi.fn(),
      onSend: vi.fn(() => Promise.resolve(true)),
      activity: { detail: "10s" },
    };
    const { rerender } = render(<ChatThread {...props} entries={[user("u1", "fix it")]} />);
    const input = screen.getByRole("textbox", { name: "Message claude" });
    fireEvent.change(input, { target: { value: "add a changelog" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "and a test" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const list = () => screen.getByRole("region", { name: "Conversation" });
    const queued = within(list()).getAllByText("Queued");
    expect(queued.map((caption) => caption.parentElement?.textContent)).toEqual([
      "Queuedadd a changelog",
      "Queuedand a test",
    ]);

    // An earlier page loaded above does not count; the first message reaching the transcript does.
    rerender(
      <ChatThread
        {...props}
        entries={[user("u0", "older"), user("u1", "fix it"), user("u2", "add a changelog")]}
      />,
    );
    expect(within(list()).getByText("Queued").parentElement).toHaveTextContent("Queuedand a test");

    // A message that did not go out is not shown as queued.
    props.onSend.mockReturnValueOnce(Promise.resolve(false));
    fireEvent.change(input, { target: { value: "never sent" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(within(list()).queryByText("never sent")).toBeNull());
  });

  test("a message sent while the agent is idle shows at once as a plain bubble, with the working line under it", () => {
    const props = {
      onKey: vi.fn(),
      onTerminal: vi.fn(),
      onSend: vi.fn(() => Promise.resolve(true)),
    };
    const { rerender } = render(<ChatThread {...props} entries={ENTRIES} />);
    const input = screen.getByRole("textbox", { name: "Message claude" });
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const list = () => screen.getByRole("region", { name: "Conversation" });
    expect(within(list()).getByText("hello")).toBeInTheDocument();
    expect(screen.queryByText("Queued")).toBeNull();
    expect(screen.getByRole("region", { name: "Running" })).toHaveTextContent("Thinking");

    // The transcript's message takes its place: shown once, and the line waits for the agent's own report.
    rerender(
      <ChatThread {...props} entries={[...ENTRIES, { kind: "user", id: "u2", text: "hello" }]} />,
    );
    expect(within(list()).getAllByText("hello")).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Running" })).toBeNull();
  });

  test("a command shows only as the agent records it, so /clear leaves the next message nothing to wait for", () => {
    const props = {
      onKey: vi.fn(),
      onTerminal: vi.fn(),
      onSend: vi.fn(() => Promise.resolve(true)),
    };
    const { rerender } = render(<ChatThread {...props} entries={ENTRIES} />);
    const input = screen.getByRole("textbox", { name: "Message claude" });
    const send = (text: string) => {
      fireEvent.change(input, { target: { value: text } });
      fireEvent.keyDown(input, { key: "Enter" });
    };
    const list = () => screen.getByRole("region", { name: "Conversation" });
    send("/clear");
    expect(within(list()).queryByText("/clear")).toBeNull();
    expect(screen.queryByRole("region", { name: "Running" })).toBeNull();
    send("!git status");
    expect(within(list()).queryByText("!git status")).toBeNull();

    // Claude Code records nothing for /clear: the new conversation starts with the next message.
    const cleared = [
      ...ENTRIES,
      { kind: "separator", id: "s2", label: "New conversation" } as const,
    ];
    rerender(<ChatThread {...props} entries={cleared} />);
    send("after clear");
    expect(within(list()).getByText("after clear")).toBeInTheDocument();
    rerender(
      <ChatThread
        {...props}
        entries={[...cleared, { kind: "user", id: "u2", text: "after clear" }]}
      />,
    );
    expect(within(list()).getAllByText("after clear")).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Running" })).toBeNull();

    // A message that starts with a path is still a message.
    send("/Users/me/notes.md says hi");
    expect(within(list()).getByText("/Users/me/notes.md says hi")).toBeInTheDocument();
  });

  test("the agent's suggestion fills the empty field, Tab takes it, and it is gone while the agent works (decision 0127)", () => {
    const props = {
      onKey: vi.fn(),
      onTerminal: vi.fn(),
      onSend: vi.fn(() => Promise.resolve(true)),
      composer: { suggestion: "run the tests" },
    };
    const { rerender } = render(<ChatThread {...props} entries={ENTRIES} />);
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message claude" });
    expect(input).toHaveAttribute("placeholder", "run the tests");
    expect(input).toHaveAccessibleDescription("Press Tab to use the suggestion");

    // A draft of the user's own is never replaced.
    fireEvent.change(input, { target: { value: "my own" } });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("my own");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("run the tests");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(props.onSend).toHaveBeenCalledWith("run the tests");
    // Sent, it waits for the agent's record: the field is back to its own placeholder.
    expect(input).toHaveAttribute("placeholder", "Message claude");

    rerender(<ChatThread {...props} entries={ENTRIES} activity={{ detail: "2s" }} />);
    expect(input).toHaveAttribute("placeholder", "Message claude");
    expect(input).not.toHaveAccessibleDescription();
  });

  test("a message's images sit above it as thumbnails and its @ files are chips, each opening in the file peek (decision 0089)", () => {
    const image = "/Users/me/.local/state/herdr-core/default/files/t70/sigo-chat.png";
    const onOpenFile = vi.fn();
    renderThread({
      entries: [
        {
          kind: "user",
          id: "u",
          text: `'${image}' Compare @apps/web/src/ui/chat-thread.tsx, then fix`,
        },
      ],
      onOpenFile,
      renderImage: (path) => <span data-testid="drawn">{path}</span>,
    });
    const list = within(screen.getByRole("region", { name: "Conversation" }));
    expect(list.getByRole("group", { name: "1 image" })).toBeInTheDocument();
    expect(list.getByTestId("drawn")).toHaveTextContent(image);
    // The path is not repeated as words in the bubble.
    expect(list.getByText(/Compare/)).not.toHaveTextContent("sigo-chat");

    fireEvent.click(list.getByRole("button", { name: "Open image sigo-chat.png" }));
    expect(onOpenFile).toHaveBeenLastCalledWith({ file: image });
    const chip = list.getByRole("button", { name: "chat-thread.tsx" });
    expect(chip).toHaveAttribute("title", "apps/web/src/ui/chat-thread.tsx");
    fireEvent.click(chip);
    expect(onOpenFile).toHaveBeenLastCalledWith({ file: "apps/web/src/ui/chat-thread.tsx" });
  });

  test("a queued message shows its images and files but opens nothing", () => {
    renderThread({
      entries: [{ kind: "user", id: "u", text: "'/tmp/a.png' read @README.md", queued: true }],
      onOpenFile: vi.fn(),
    });
    const list = within(screen.getByRole("region", { name: "Conversation" }));
    expect(list.getByRole("img", { name: "Image a.png" })).toBeInTheDocument();
    expect(list.getByText("README.md")).toBeInTheDocument();
    expect(list.queryByRole("button", { name: /a\.png|README/ })).toBeNull();
  });

  test("the first message of a new conversation opens the stream before the transcript exists", () => {
    render(
      <ChatThread
        entries={[]}
        status="notStarted"
        onSend={() => Promise.resolve(true)}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.queryByRole("region", { name: "Conversation" })).toBeNull();
    const input = screen.getByRole("textbox", { name: "Message claude" });
    fireEvent.change(input, { target: { value: "start here" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(
      within(screen.getByRole("region", { name: "Conversation" })).getByText("start here"),
    ).toBeInTheDocument();
    expect(screen.queryByText("What should we work on?")).toBeNull();
  });

  test("an empty conversation names the agent and where it runs, and its pills open the composer's menus", async () => {
    const listCommands = vi.fn(async () => [{ name: "review", description: "Review changes" }]);
    const searchFiles = vi.fn(async () => [{ mention: "README.md", name: "README.md", dir: "" }]);
    render(
      <ChatThread
        entries={[]}
        status="notStarted"
        agent="claude"
        where={{ folder: "/a/sigo", branch: "main" }}
        composer={{ agentName: "Claude Code", listCommands, searchFiles }}
        onSend={() => Promise.resolve(true)}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    const intro = screen.getByRole("status", { name: "What should we work on?" });
    // Agent, folder by name (its path as the tooltip) and branch, in one line.
    expect(screen.getByTitle("/a/sigo").parentElement).toHaveTextContent(/^Claude Codesigomain$/);
    expect(intro.querySelector('[data-agent="claude"]')).not.toBeNull();
    const input = screen.getByRole("textbox", { name: "Message Claude Code" });
    fireEvent.click(screen.getByRole("button", { name: "Commands and skills" }));
    expect(input).toHaveValue("/");
    expect(input).toHaveFocus();
    await vi.waitFor(() => expect(listCommands).toHaveBeenCalled());
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Files and folders" }));
    expect(input).toHaveValue("@");
    expect(input).toHaveFocus();
    await vi.waitFor(() => expect(searchFiles).toHaveBeenCalledWith("", expect.anything()));
  });

  test("an empty conversation offers no pill for a menu the composer lacks", () => {
    render(
      <ChatThread
        entries={[]}
        status="notStarted"
        onSend={() => Promise.resolve(true)}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.getByRole("status", { name: "What should we work on?" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Commands and skills|Files and folders/ }),
    ).toBeNull();
  });

  test("Stop before the answer takes the message out of the stream and back into the field", async () => {
    const onStop = vi.fn(async () => ({ id: "u", text: "Wrap up SIGO-13" }));
    renderThread({ activity: { detail: "2 s" }, composer: { onStop } });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await vi.waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message claude" })).toHaveValue(
        "Wrap up SIGO-13",
      ),
    );
    expect(
      within(screen.getByRole("region", { name: "Conversation" })).queryByText("Wrap up SIGO-13"),
    ).toBeNull();
  });

  test("a message sent from here and handed back leaves no copy of it in the stream", async () => {
    // Seen on Claude Code 2.1.345: the transcript recorded the message, then Stop handed it back.
    const props = {
      onKey: vi.fn(),
      onTerminal: vi.fn(),
      onSend: vi.fn(() => Promise.resolve(true)),
    };
    const { rerender } = render(<ChatThread {...props} entries={ENTRIES} />);
    const input = screen.getByRole("textbox", { name: "Message claude" });
    fireEvent.change(input, { target: { value: "Count to 40" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const recorded = [...ENTRIES, { kind: "user", id: "u2", text: "Count to 40" } as const];
    const onStop = vi.fn(async () => ({ id: "u2", text: "Count to 40" }));
    rerender(
      <ChatThread
        {...props}
        entries={recorded}
        activity={{ detail: "2 s" }}
        composer={{ onStop }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await vi.waitFor(() => expect(input).toHaveValue("Count to 40"));
    rerender(<ChatThread {...props} entries={recorded} composer={{ onStop }} />);
    expect(
      within(screen.getByRole("region", { name: "Conversation" })).queryByText("Count to 40"),
    ).toBeNull();
    expect(screen.queryByRole("region", { name: "Running" })).toBeNull();
  });

  test("has no running strip while the agent is not working", () => {
    renderThread();
    expect(screen.queryByRole("region", { name: "Running" })).toBeNull();
  });

  test("renders a one-row composer: the draft beside a Send that waits until there is text", () => {
    renderThread();
    const input = screen.getByRole("textbox", { name: "Message claude" });
    expect(input).toHaveAttribute("rows", "1");
    const composer = input.closest('[data-slot="chat-composer-box"]');
    // A soft shadow, no outline; deeper while the field has focus (decision 0148).
    expect(composer).toHaveClass(
      "rounded-panel",
      "shadow-composer",
      "focus-within:shadow-composer-focus",
    );
    const sendButton = screen.getByRole("button", { name: "Send" });
    // Send stays on the draft's row (decision 0119).
    expect(sendButton.parentElement).toBe(input.closest("label")?.parentElement);
    expect(sendButton).toBeDisabled();
    expect(sendButton).toHaveClass("size-8", "rounded-capsule", "bg-fill-faint", "text-fg-subtle");
    fireEvent.change(input, { target: { value: "ship it" } });
    expect(sendButton).toBeEnabled();
    expect(sendButton).toHaveClass("bg-fill-primary", "text-fg-on-primary");
    // Attachments arrive with decision 0090; there is no microphone.
    expect(screen.queryByRole("button", { name: /add image|attach/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /speak|mic|voice/i })).toBeNull();
  });

  test("asks for earlier messages near the top, and says when they are on their way", () => {
    const onLoadOlder = vi.fn();
    renderThread({ onLoadOlder });
    expect(screen.queryByText("Loading earlier messages")).toBeNull();
    // jsdom lays nothing out, so the list sits at the top already.
    fireEvent.scroll(screen.getByRole("region", { name: "Conversation" }));
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
    renderThread({ loadingOlder: true });
    expect(screen.getByText("Loading earlier messages")).toHaveAttribute("role", "status");
  });

  test("omits surface-card when bare", () => {
    renderThread({ bare: true });
    expect(document.querySelector('[data-slot="chat-thread"]')).not.toHaveClass("bg-surface-card");
  });

  test("folds tool calls in a row into one line; open, each row starts collapsed and reveals details when clicked", () => {
    renderThread();
    // A command and a thinking block: thinking is not counted (decision 0101).
    const group = screen.getByRole("button", { name: "Ran 1 command" });
    expect(group).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /pnpm check/ })).toBeNull();
    fireEvent.click(group);
    expect(screen.getByRole("group", { name: "Ran 1 command" })).toBeInTheDocument();
    const row = screen.getByRole("button", { name: /pnpm check/ });
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(row).toHaveAccessibleName(/done/i);
    expect(screen.queryByText("lint ✓")).toBeNull();
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("lint ✓")).toBeInTheDocument();
  });

  test("puts the request in the composer above the field, wires keys and Open in terminal, and refuses sending", () => {
    const { onKey, onTerminal, onSend } = renderThread({
      request: { waitedSince: 0, now: 4 * 60_000, question: "Advance to done?" },
    });
    const card = screen.getByRole("region", { name: "Waiting for reply" });
    const input = screen.getByRole("textbox", { name: "Message claude" });
    expect(card.closest('[data-slot="chat-composer"]')).not.toBeNull();
    expect(card.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send Esc" }));
    expect(onKey).toHaveBeenCalledWith("esc");
    fireEvent.click(screen.getByRole("button", { name: "Open in terminal" }));
    expect(onTerminal).toHaveBeenCalledOnce();

    // The field stays, but nothing goes out until the question is answered (decision 0117).
    expect(input).toHaveAttribute("placeholder", "Answer in the terminal to continue");
    fireEvent.change(input, { target: { value: "go on" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(onSend).not.toHaveBeenCalled();
    expect(input).toHaveValue("go on");
  });

  test("an options request asks for a pick in the field's placeholder", () => {
    renderThread({
      request: {
        waitedSince: 0,
        now: 0,
        question: "Advance to done?",
        options: [{ key: "1", text: "Advance" }],
      },
    });
    expect(screen.getByRole("textbox", { name: "Message claude" })).toHaveAttribute(
      "placeholder",
      "Pick an option to continue",
    );
  });

  test("Enter sends trimmed text and clears; Shift+Enter, IME composition, and blank input do not send", () => {
    const { onSend } = renderThread();
    const input = screen.getByRole("textbox", { name: "Message claude" });
    expect(input).toHaveAttribute("placeholder", "Message claude");

    // Empty draft does not send on click or Enter.
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "  run check  " } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).toHaveBeenCalledExactlyOnceWith("run check");
    expect(input).toHaveValue("");

    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).toHaveBeenCalledOnce();

    fireEvent.change(input, { target: { value: "again" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).toHaveBeenLastCalledWith("again");
  });

  test("draws markdown entries through renderMarkdown, or as plain text without it", () => {
    const entries: readonly ChatEntry[] = [{ kind: "markdown", id: "m", text: "**bold** text" }];
    const { unmount } = render(
      <ChatThread
        entries={entries}
        renderMarkdown={(text) => <em data-testid="md">{text}</em>}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.getByTestId("md").textContent).toBe("**bold** text");
    unmount();
    render(<ChatThread entries={entries} onKey={vi.fn()} onTerminal={vi.fn()} />);
    expect(screen.getByText("**bold** text")).toBeTruthy();
  });

  test("labels a compaction boundary with its time and keeps the summary collapsed until opened", () => {
    render(
      <ChatThread
        entries={[{ kind: "compaction", id: "c", text: "kept summary", time: "12:40" }]}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    const boundary = screen.getByRole("button", { name: "Context compacted · 12:40" });
    expect(screen.queryByText("kept summary")).toBeNull();
    fireEvent.click(boundary);
    expect(screen.getByRole("region", { name: "Summary kept after compaction" }).textContent).toBe(
      "kept summary",
    );
  });

  test("folds a finished turn's work into a Worked for line that opens to its steps, which have no message actions", () => {
    const onCopy = vi.fn();
    render(
      <ChatThread
        entries={[
          {
            kind: "work",
            id: "w",
            label: "Worked for 4m 12s",
            entries: [{ kind: "markdown", id: "m1", text: "Looking at the adapter." }],
          },
          { kind: "markdown", id: "m2", text: "Fixed.", time: "09:46", answer: true },
        ]}
        onCopy={onCopy}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    const fold = screen.getByRole("button", { name: "Worked for 4m 12s" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Looking at the adapter.")).toBeNull();
    fireEvent.click(fold);
    expect(screen.getByRole("group", { name: "Worked for 4m 12s" }).textContent).toBe(
      "Looking at the adapter.",
    );
    // Only the answer offers Copy; the step inside the fold does not.
    expect(screen.getAllByRole("button", { name: "Copy message" })).toHaveLength(1);
  });

  test("offers a message's time and Copy, copying its text; without onCopy only the time remains", async () => {
    // The agent's copy fails: its Copy keeps the icon; the user's turns into a check for 1.5s (decision 0148).
    const onCopy = vi.fn((text: string) => text === "Fix it");
    const entries: readonly ChatEntry[] = [
      { kind: "user", id: "u", text: "Fix it", time: "09:42" },
      { kind: "markdown", id: "m", text: "Fixed **now**.", time: "09:46", answer: true },
      // A step of a running turn has no actions.
      { kind: "markdown", id: "s", text: "Checking the tests.", time: "09:47" },
    ];
    const { unmount } = render(
      <ChatThread entries={entries} onCopy={onCopy} onKey={vi.fn()} onTerminal={vi.fn()} />,
    );
    expect(screen.getByText("09:42")).toBeTruthy();
    const [userCopy, agentCopy] = screen.getAllByRole("button", { name: "Copy message" });
    fireEvent.click(userCopy!);
    fireEvent.click(agentCopy!);
    expect(onCopy.mock.calls).toEqual([["Fix it"], ["Fixed **now**."]]);
    await vi.waitFor(() => expect(userCopy).toHaveAccessibleName("Copied"));
    expect(agentCopy).toHaveAccessibleName("Copy message");
    await vi.waitFor(() => expect(userCopy).toHaveAccessibleName("Copy message"), {
      timeout: 2500,
    });
    unmount();
    render(<ChatThread entries={entries} onKey={vi.fn()} onTerminal={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Copy message" })).toBeNull();
    expect(screen.getByText("09:46")).toBeTruthy();
  });

  test("draws a notice as a quiet note with its time, but not a completed one (decision 0136)", () => {
    render(
      <ChatThread
        entries={[
          {
            kind: "notice",
            id: "n",
            text: "Background command finished",
            tone: "failed",
            time: "09:09",
          },
          { kind: "notice", id: "d", text: "Background command completed", tone: "done" },
        ]}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.getByRole("note").textContent).toBe("Background command finished09:09");
  });

  test("draws a subagent as a group: latest action while running, nested tools and result when opened", () => {
    const tools = ["a", "b", "c", "d", "e"].map((id) => ({
      id,
      label: "Read",
      summary: `${id}.ts · 10 lines`,
      status: "done" as const,
    }));
    renderThread({
      entries: [
        {
          kind: "subagent",
          id: "g1",
          agent: {
            type: "Explore",
            task: "Find every record kind",
            meta: "5 tools · 31 s",
            status: "running",
            activity: { verb: "Search", subject: '"type":' },
            tools,
          },
        },
        {
          kind: "subagent",
          id: "g2",
          agent: {
            type: "Review",
            task: "Check ChatThread",
            meta: "6 tools · 1 m 12 s",
            status: "done",
            tools: tools.slice(0, 2),
            result: "Board and code match.",
          },
        },
      ],
    });
    const running = screen.getByRole("region", { name: "Subagent Explore, running" });
    expect(running.textContent).toContain("Find every record kind");
    expect(running.textContent).toContain('Search "type":');
    fireEvent.click(screen.getByRole("button", { name: /Explore/ }));
    // Three nested tools, then the rest behind one action.
    expect(running.textContent).toContain("c.ts");
    expect(running.textContent).not.toContain("d.ts");
    fireEvent.click(screen.getByRole("button", { name: "2 more tools" }));
    expect(running.textContent).toContain("e.ts");
    const done = screen.getByRole("region", { name: "Subagent Review, done" });
    expect(done.textContent).not.toContain("Board and code match.");
    fireEvent.click(screen.getByRole("button", { name: /Review/ }));
    expect(done.textContent).toContain("Board and code match.");
  });

  test("draws a background subagent as one row where it started, opening to what it did (decision 0136)", () => {
    renderThread({
      entries: [
        {
          kind: "subagent",
          id: "g1",
          agent: {
            type: "Review",
            task: "Check ChatThread",
            meta: "Background · 6 tools · 1 m 12 s",
            status: "running",
            background: true,
            activity: { verb: "Read", subject: "chat-thread.tsx" },
            tools: [
              { id: "n1", label: "Read", summary: "chat-thread.tsx · 40 lines", status: "done" },
            ],
          },
        },
      ],
    });
    const stream = screen.getByRole("region", { name: "Conversation" });
    // No live card: the latest action and the counts are the strip's.
    expect(within(stream).queryByRole("region", { name: /subagent/i })).toBeNull();
    expect(within(stream).queryByText("Read chat-thread.tsx")).toBeNull();
    const row = within(stream).getByRole("button", {
      name: "Started in background Review · Check ChatThread, running",
    });
    expect(row).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(row);
    expect(within(stream).getByText("chat-thread.tsx · 40 lines")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Background work" })).toBeInTheDocument();
  });

  test("draws a command in monospace with what it printed", () => {
    render(
      <ChatThread
        entries={[
          { kind: "command", id: "m", command: "/model opus", output: "Set model", time: "12:46" },
        ]}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.getByRole("note").textContent).toBe("/model opus · Set model12:46");
    expect(screen.getByText("/model opus")).toHaveClass("font-mono");
  });

  test("follows new entries at the bottom; scrolled up, it stays put and counts them in a capsule", () => {
    const first: ChatEntry[] = [{ kind: "user", id: "u1", text: "one" }];
    const { rerender } = render(
      <ChatThread entries={first} onKey={vi.fn()} onTerminal={vi.fn()} />,
    );
    const list = document.querySelector<HTMLElement>('[data-slot="chat-thread-list"]')!;
    // jsdom has no layout: give the list a scrollable geometry.
    Object.defineProperty(list, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(list, "clientHeight", { configurable: true, value: 300 });
    list.scrollTop = 200;
    fireEvent.scroll(list);
    const more: ChatEntry[] = [
      ...first,
      { kind: "user", id: "u2", text: "two" },
      { kind: "user", id: "u3", text: "three" },
    ];
    rerender(<ChatThread entries={more} onKey={vi.fn()} onTerminal={vi.fn()} />);
    expect(list.scrollTop).toBe(200);
    // Scrolled back, the scrollbar stays in view, as the terminal's does.
    expect(list).toHaveAttribute("data-scrolled-back");
    fireEvent.click(screen.getByRole("button", { name: "2 new messages" }));
    expect(list.scrollTop).toBe(1000);
    expect(list).not.toHaveAttribute("data-scrolled-back");
    // The pointer over the list shows the scrollbar too.
    fireEvent.pointerEnter(list);
    expect(list).toHaveAttribute("data-pointer-inside");
    fireEvent.pointerLeave(list);
    expect(list).not.toHaveAttribute("data-pointer-inside");
    expect(screen.queryByRole("button", { name: /new message/ })).toBeNull();
    // Back at the bottom, the next entry follows without a capsule.
    rerender(
      <ChatThread
        entries={[...more, { kind: "user", id: "u4", text: "four" }]}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /new message/ })).toBeNull();
  });

  test("sending brings a scrolled-up list back to the latest", () => {
    const first: ChatEntry[] = [{ kind: "user", id: "u1", text: "one" }];
    const onSend = vi.fn();
    const { rerender } = render(
      <ChatThread entries={first} onSend={onSend} onKey={vi.fn()} onTerminal={vi.fn()} />,
    );
    const list = document.querySelector<HTMLElement>('[data-slot="chat-thread-list"]')!;
    Object.defineProperty(list, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(list, "clientHeight", { configurable: true, value: 300 });
    list.scrollTop = 200;
    fireEvent.scroll(list);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "ship it" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).toHaveBeenCalledWith("ship it");
    expect(list.scrollTop).toBe(1000);
    rerender(
      <ChatThread
        entries={[...first, { kind: "user", id: "u2", text: "ship it" }]}
        onSend={onSend}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /new message/ })).toBeNull();
  });

  test("hides the request card and composer while the conversation cannot be shown", () => {
    render(
      <ChatThread
        entries={[]}
        status="unavailable"
        request={{ question: "Proceed?", waitedSince: 0, now: 0 }}
        onSend={vi.fn()}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("Chat isn't available");
    expect(screen.queryByText("Proceed?")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("ChatThread task board", () => {
  const plan = (running: boolean): ChatEntry => ({
    kind: "plan",
    id: "plan-1",
    label: running ? "Tasks 1/3" : "Completed 1 of 3 tasks",
    ...(running && { running: true, current: "Write the fix" }),
    tasks: [
      { key: "1", text: "Read the code", status: "completed" },
      { key: "2", text: "Write the fix", status: running ? "in_progress" : "pending" },
      { key: "3", text: "Run pnpm check", status: "pending" },
    ],
  });
  const board = () => screen.queryByRole("region", { name: "Tasks" });

  test("pins the running turn's plan above the composer, out of the stream, and folds it from its header", () => {
    const onTasksFolded = vi.fn();
    const { rerender } = render(
      <ChatThread
        entries={[...ENTRIES, plan(true)]}
        onSend={vi.fn()}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
        onTasksFolded={onTasksFolded}
      />,
    );
    expect(board()).not.toBeNull();
    // No plan line in the stream: the open board's header does not name the current task.
    expect(screen.queryByRole("button", { name: /Write the fix/ })).toBeNull();
    expect(screen.getAllByRole("listitem").map((item) => item.getAttribute("aria-label"))).toEqual(
      expect.arrayContaining([
        "Read the code, done",
        "Write the fix, in progress",
        "Run pnpm check",
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Tasks\s*1\/3$/ }));
    expect(onTasksFolded).toHaveBeenCalledWith("plan-1");

    rerender(
      <ChatThread
        entries={[...ENTRIES, plan(true)]}
        onSend={vi.fn()}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
        tasksFolded="plan-1"
        onTasksFolded={onTasksFolded}
      />,
    );
    const folded = screen.getByRole("button", { name: /^Tasks 1\/3\s*· Write the fix$/ });
    expect(folded.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("listitem", { name: "Run pnpm check" })).toBeNull();

    // The fold belonged to that plan: the next turn's plan opens again.
    rerender(
      <ChatThread
        entries={[...ENTRIES, { ...plan(true), id: "plan-2" }]}
        onSend={vi.fn()}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
        tasksFolded="plan-1"
        onTasksFolded={onTasksFolded}
      />,
    );
    expect(screen.getByRole("listitem", { name: "Run pnpm check" })).toBeTruthy();
  });

  test("leaves a finished turn's plan in the stream, with no board", () => {
    renderThread({ entries: [...ENTRIES, plan(false)] });
    expect(board()).toBeNull();
    expect(screen.getByRole("button", { name: "Completed 1 of 3 tasks" })).toBeTruthy();
  });

  test("folds by itself while a question is open; opening it then keeps the pane's choice", () => {
    const onTasksFolded = vi.fn();
    renderThread({
      entries: [...ENTRIES, plan(true)],
      request: { question: "Proceed?", waitedSince: 0, now: 0 },
      onTasksFolded,
      tasksFolded: undefined,
    });
    fireEvent.click(screen.getByRole("button", { name: /^Tasks 1\/3\s*· Write the fix$/ }));
    expect(
      screen.getByRole("button", { name: /^Tasks\s*1\/3$/ }).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(onTasksFolded).not.toHaveBeenCalled();
  });
});
