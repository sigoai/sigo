import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { ChatThread } from "./chat-thread.tsx";

describe("ChatThread views and command output", () => {
  test("Ctrl+O switches Normal and Detailed while Chat has focus (decision 0150)", () => {
    const onView = vi.fn();
    render(
      <ChatThread
        entries={[{ kind: "user", id: "u", text: "Fix it" }]}
        view="detailed"
        onView={onView}
        onSend={vi.fn()}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "o", ctrlKey: true });
    expect(onView).toHaveBeenCalledWith("normal");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "o", metaKey: true });
    expect(onView).toHaveBeenCalledTimes(1);
  });

  test("draws a command in monospace with everything it printed, folded past 8 lines (decision 0150)", () => {
    const output = Array.from({ length: 10 }, (_, line) => `line ${line + 1}`).join("\n");
    render(
      <ChatThread
        entries={[{ kind: "command", id: "m", command: "/cost", output, time: "12:46" }]}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    expect(screen.getByRole("note").textContent).toBe("/cost12:46");
    expect(screen.getByText("/cost")).toHaveClass("font-mono");
    expect(screen.getByText(/line 8/)).toBeTruthy();
    expect(screen.queryByText(/line 9/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 10 lines" }));
    expect(screen.getByText(/line 10/)).toBeTruthy();
  });
});
