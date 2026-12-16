import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { ChatThread } from "./chat-thread.tsx";

describe("ChatThread notices", () => {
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

  test("draws a notice as plain words: only a failure's name is danger, a hook's command is monospace (decision 0151)", () => {
    render(
      <ChatThread
        entries={[
          {
            kind: "notice",
            id: "e",
            text: "API error",
            detail: "Overloaded · Retrying",
            tone: "failed",
          },
          {
            kind: "notice",
            id: "h",
            text: "Stop hook",
            command: "pnpm format",
            detail: "Formatted 2 files",
            tone: "hook",
          },
        ]}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
      />,
    );
    const [error, hook] = screen.getAllByRole("note");
    expect(error?.textContent).toBe("API error · Overloaded · Retrying");
    expect([...(error?.querySelectorAll(".text-danger") ?? [])].map((n) => n.textContent)).toEqual([
      "API error",
    ]);
    expect(hook?.querySelector(".text-danger")).toBeNull();
    expect(screen.getByText("pnpm format").classList.contains("font-mono")).toBe(true);
    // No icon: the words carry the notice.
    expect(error?.querySelector("svg")).toBeNull();
  });
});
