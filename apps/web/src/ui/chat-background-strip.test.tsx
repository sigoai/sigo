import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, onTestFinished, test, vi } from "vitest";

import { ChatBackgroundStrip, type ChatBackgroundItem } from "./chat-background-strip.tsx";
import { ChatThread, type ChatEntry } from "./chat-thread.tsx";

type Status = "running" | "done" | "failed" | "interrupted";

const agent = (id: string, status: Status = "running"): ChatEntry => ({
  kind: "subagent",
  id,
  agent: {
    type: "Explore",
    task: `Find every record kind ${id}`,
    meta: "Background · 9 tools · 2 m 14 s",
    toolCount: 9,
    durationMs: 134_000,
    status,
    background: true,
    ...(status === "running" && {
      activity: { verb: "Read", subject: "contexts/conversations/src/claude-transcript.ts" },
    }),
    tools: [
      { id: `${id}-n`, label: "Read", summary: "chat-entries.ts · 40 lines", status: "done" },
    ],
  },
});

const command = (id: string, status: Status = "running"): ChatEntry => ({
  kind: "tools",
  id: `tools-${id}`,
  tools: [
    {
      id,
      kind: "command",
      label: "pnpm check",
      summary: "Running in the background",
      status,
      background: true,
      backgroundTask: {
        description: "Run the full check",
        latest: status === "failed" ? "Background command failed with exit code 1" : "pnpm check",
        ...(status !== "running" && { durationMs: 492_000 }),
      },
      block: { label: "Command output", lines: [{ parts: [{ text: "$ pnpm check" }] }] },
    },
  ],
});

/** The strip's items, as ChatThread picks them out of its entries. */
function itemsOf(entries: readonly ChatEntry[]): ChatBackgroundItem[] {
  return entries.flatMap((entry): ChatBackgroundItem[] =>
    entry.kind === "subagent"
      ? [{ id: entry.id, agent: entry.agent }]
      : entry.kind === "tools"
        ? entry.tools.map((tool) => ({ id: tool.id, tool }))
        : [],
  );
}

const strip = () => screen.queryByRole("region", { name: "Background work" });

describe("ChatBackgroundStrip", () => {
  test("names each item, its facts and its latest action; a row opens to what it did, a failed one is dismissed", () => {
    const onDismiss = vi.fn();
    render(
      <ChatBackgroundStrip
        items={itemsOf([agent("a"), command("c", "done"), command("f", "failed")])}
        onDismiss={onDismiss}
      />,
    );
    // A row is named by its text: name, description, facts, state and latest action.
    const running = screen.getByRole("button", {
      name: "Explore Find every record kind a 9 tools · 2m 14s running Read contexts/conversations/src/claude-transcript.ts",
    });
    expect(running).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(running);
    expect(running).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("chat-entries.ts · 40 lines")).toBeInTheDocument();

    expect(
      screen.getByRole("button", {
        name: "Command Run the full check Finished · 8m 12s pnpm check",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Command Run the full check Failed Background command failed with exit code 1",
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss Command" }));
    expect(onDismiss).toHaveBeenCalledWith("f");
  });

  test("folds three running items into one summary row that opens to every row; ended ones do not count", () => {
    const { rerender } = render(
      <ChatBackgroundStrip
        items={itemsOf([agent("a"), agent("b"), command("f", "failed")])}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: /running in the background/ })).toBeNull();

    rerender(
      <ChatBackgroundStrip
        items={itemsOf([agent("a"), agent("b"), command("c"), command("f", "failed")])}
        onDismiss={vi.fn()}
      />,
    );
    const summary = screen.getByRole("button", { name: "3 running in the background" });
    expect(summary).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    fireEvent.click(summary);
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
  });
});

describe("ChatThread background strip", () => {
  const user: ChatEntry = { kind: "user", id: "u", text: "Run the gate" };
  const renderThread = (entries: readonly ChatEntry[]) => {
    const props = { onSend: vi.fn(), onKey: vi.fn(), onTerminal: vi.fn() };
    const view = render(<ChatThread entries={entries} {...props} />);
    return (next: readonly ChatEntry[]) => view.rerender(<ChatThread entries={next} {...props} />);
  };
  const fakeTimers = () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
  };

  test("sits above the composer and lasts past the turn that started the work", () => {
    renderThread([
      user,
      {
        kind: "work",
        id: "w",
        label: "Worked for 4s · 1 running in the background",
        entries: [agent("a")],
      },
      { kind: "markdown", id: "m", text: "Started the review.", answer: true },
    ]);
    const region = strip();
    expect(region).not.toBeNull();
    expect(
      within(region as HTMLElement).getByRole("button", {
        name: /^Explore Find every record kind a /,
      }),
    ).toBeTruthy();
    expect(
      region?.compareDocumentPosition(screen.getByRole("textbox", { name: "Message claude" })),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  test("a finished item shows its time briefly, then leaves", () => {
    fakeTimers();
    const update = renderThread([user, command("c")]);
    expect(
      screen.getByRole("button", { name: "Command Run the full check running pnpm check" }),
    ).toBeTruthy();
    update([user, command("c", "done")]);
    expect(
      screen.getByRole("button", { name: /^Command Run the full check Finished · 8m 12s / }),
    ).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(strip()).toBeNull();
  });

  test("a failed item stays until dismissed", () => {
    fakeTimers();
    const update = renderThread([user, command("c")]);
    update([user, command("c", "failed")]);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(
      screen.getByRole("button", { name: /^Command Run the full check Failed / }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss Command" }));
    expect(strip()).toBeNull();
  });

  test("work that ended before the thread saw it run never shows", () => {
    renderThread([user, command("c", "failed"), agent("a", "done")]);
    expect(strip()).toBeNull();
  });
});
